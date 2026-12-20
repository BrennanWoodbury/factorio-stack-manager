# Multi-stage build producing a single image that serves the API + built SPA.
# Node 26 is required: the app uses the built-in node:sqlite module (no native
# build step), which is available without a flag on this version.
#
# Published for linux/amd64 and linux/arm64. The two build stages produce plain
# JavaScript and static files, so they run on the build machine's own platform
# ($BUILDPLATFORM) and only the runtime stage is built for each target.

# --- Frontend build ---
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# --- Backend build ---
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS backend-build
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# --- Runtime ---
FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY --from=backend-build /app/backend/dist ./dist
COPY --from=frontend /app/frontend/dist /app/frontend/dist
# Keep build identity independent of environment overrides during container recreation.
ARG APP_VERSION=dev
RUN printf '%s\n' "$APP_VERSION" > /app/backend/build-version
EXPOSE 8080
# Liveness: any HTTP response from the API (even 401) means the server is up.
# Uses Node's built-in fetch so no curl/wget is needed in the image. Asks the port
# FSM wrote at startup (8080 on a bridge, 34190 on the host's network, or PORT),
# then PORT, then 8080.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "let p;try{p=require('fs').readFileSync('/tmp/fsm-web-port','utf8').trim()}catch{}fetch('http://127.0.0.1:'+(p||process.env.PORT||8080)+'/api/system/status').then(()=>process.exit(0)).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
