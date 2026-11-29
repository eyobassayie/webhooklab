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

# ── build: production Vite bundle ──
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN NODE_ENV=production pnpm --filter @webhooklab/web build

# ── runtime: unprivileged Nginx serving the SPA and proxying the API ──
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
# Rendered by the image's entrypoint (envsubst) into /etc/nginx/conf.d/default.conf.
ENV API_UPSTREAM=api:4000
COPY infrastructure/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
