#!/bin/bash
set -e

if [ ! -L .env ] || [ ! -f data/config/.env ]; then
    echo "Prepare the Docker configuration first: sh scripts/prepare-docker.sh" >&2
    exit 1
fi

echo "Starting notfckbot..."
docker compose up -d --build -V
echo "Bot started successfully!"
echo "To view logs, run: docker compose logs -f app"
