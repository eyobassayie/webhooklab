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

# ── build: bundle the API, and a production node_modules holding only Prisma ──
FROM deps AS build
COPY tsconfig.base.json ./
COPY scripts scripts
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter @webhooklab/api build
# The bundle inlines every dependency except @prisma/client, whose generated
# client and query engine must sit in node_modules for the runtime platform.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @webhooklab/db deploy --prod --ignore-scripts /out \
 && cp -r packages/db/prisma /out/prisma \
 && cd packages/db && pnpm exec prisma generate --schema /out/prisma/schema.prisma

# ── migrate: one-shot schema sync (the project uses `prisma db push`) ──
FROM build AS migrate
WORKDIR /repo/packages/db
USER node
CMD ["./node_modules/.bin/prisma", "db", "push", "--skip-generate"]

# ── runtime: plain Node, non-root, no package manager or sources ──
FROM ${NODE_IMAGE} AS runtime
# openssl for Prisma's engine; npm/corepack aren't needed at runtime, so they go.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/api/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/index.js"]
