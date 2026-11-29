# syntax=docker/dockerfile:1.7
# Build context: repository root (see docker-compose.yml).

ARG NODE_IMAGE=node:22-bookworm-slim

# ── base: Node + pnpm (version pinned by package.json "packageManager") ──
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable
WORKDIR /repo

# ── deps: workspace install from the lockfile (cached by manifests only) ──
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/security/package.json packages/security/
COPY packages/shared/package.json packages/shared/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# ── build: bundle the worker, and a production node_modules holding only Prisma ──
FROM deps AS build
COPY tsconfig.base.json ./
COPY scripts scripts
COPY packages packages
COPY apps/worker apps/worker
RUN pnpm --filter @webhooklab/worker build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @webhooklab/db deploy --prod --ignore-scripts /out \
 && cp -r packages/db/prisma /out/prisma \
 && cd packages/db && pnpm exec prisma generate --schema /out/prisma/schema.prisma

# ── runtime: plain Node, non-root ──
FROM ${NODE_IMAGE} AS runtime
# openssl for Prisma's engine; npm/corepack aren't needed at runtime, so they go.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
# The worker has no HTTP port: it refreshes this file while its queue consumer
# runs and Postgres answers, and the healthcheck requires it to be fresh.
ENV NODE_ENV=production WORKER_HEARTBEAT_FILE=/tmp/worker.heartbeat
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/worker/dist ./dist
USER node
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "try { process.exit(Date.now() - require('fs').statSync(process.env.WORKER_HEARTBEAT_FILE).mtimeMs < 45000 ? 0 : 1) } catch { process.exit(1) }"]
# Graceful shutdown on SIGTERM lets in-flight deliveries finish.
STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "dist/index.js"]
