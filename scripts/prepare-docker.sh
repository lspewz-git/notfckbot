#!/bin/sh
# Run on the Linux host with the app stopped. Keep the project's .env entry point
# for Compose, but let the unprivileged process replace the file atomically.
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ ! -f .env ] || [ -L data ] || [ -L data/config ] || [ -L data/config/.env ]; then
    echo "Expected .env and local data directories." >&2
    exit 1
fi
# The read-only project bind must already have the nested dependency mount point.
mkdir -p data/config node_modules
if [ -L .env ]; then
    [ "$(readlink .env)" = data/config/.env ] || { echo "Unexpected .env link" >&2; exit 1; }
else
    if [ -e data/config/.env ]; then
        echo "Two configuration files found. Reconcile them before continuing." >&2
        exit 1
    fi
    mv .env data/config/.env
    ln -s data/config/.env .env || { mv data/config/.env .env; exit 1; }
fi
for file in .cron-status.json .shutdown.json; do
    if [ -f "$file" ] && [ ! -e "data/$file" ]; then
        mv "$file" "data/$file"
    fi
done
chmod 700 data data/config
chmod 600 data/config/.env
# node:node in the official Node image. Never change ownership of code or TLS keys.
chown -Rh 1000:1000 data
