# syntax=docker/dockerfile:1
# Forge Sentinel: one image with the bot, API, scheduler and the built dashboard.
# Build: docker build -t forgesentinel:1.0.0 .
ARG NODE_IMAGE=node:24.22.1-bookworm-slim

# ── 1. All dependencies (workspaces) ───────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/fake-discord/package.json packages/fake-discord/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

# ── 2. Build the dashboard (Vite) and the server bundle (esbuild) ─────────────────────────
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN npm run build

# ── 3. Production dependencies of the server only ─────────────────────────────────────────
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/fake-discord/package.json packages/fake-discord/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace @forge/server --no-audit --no-fund && npm cache clean --force

# ── 4. Runtime ────────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
# Welcome and rank cards are rendered with system fonts (DejaVu covers Turkish characters).
RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 10001 forge \
  && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin forge \
  && mkdir -p /data && chown 10001:10001 /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web \
    MIGRATIONS_DIR=/app/drizzle

WORKDIR /app
COPY --from=prod-deps /src/node_modules ./node_modules
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/drizzle ./drizzle
COPY --from=build /src/apps/web/dist ./web
# package.json marks dist/index.js as an ES module.
COPY apps/server/package.json ./package.json

LABEL org.opencontainers.image.title="Forge Sentinel" \
      org.opencontainers.image.description="Self-hosted Discord management: moderation, security, community tools and dashboard" \
      org.opencontainers.image.licenses="Apache-2.0"

USER 10001:10001
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/index.js"]
