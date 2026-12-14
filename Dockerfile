FROM node:22-slim AS panel
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY admin ./admin
COPY scripts/build-panel.js ./scripts/build-panel.js
RUN npm run build:panel

FROM node:22-slim

WORKDIR /app

# Production dependencies only: the tests, linters and type checker stay out of the image.
# Waiting for the database is the healthcheck's job in docker-compose.yml.
COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY login-link.js reset-db.js ./
COPY admin ./admin
COPY --from=panel /app/admin/dist ./admin/dist

RUN install -d -o node -g node -m 0700 /app/data
ENV SHUTDOWN_FILE=/app/data/.shutdown.json CRON_STATUS_FILE=/app/data/.cron-status.json
USER node
# MariaDB schema synchronization runs before the panel starts listening.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 CMD ["node", "src/admin/healthcheck.js"]
CMD ["node", "src/index.js"]
