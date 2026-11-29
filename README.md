# WebhookLab

**Capture, inspect, deliver and replay webhooks, without losing one.**

WebhookLab gives every endpoint a public URL that records incoming requests byte-for-byte. You can watch them arrive live in a dark-mode inspector. Each captured event is forwarded to your own services with HMAC signatures, retries with jittered backoff, and a full attempt history. Any event can be replayed on demand.

It is a TypeScript monorepo built for correctness:
- An event is acknowledged only after it is durably stored.
- Deliveries are at-least-once through a transactional outbox.
- Outbound requests are protected against SSRF, with DNS pinning.
- Signing secrets are encrypted at rest.

---

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Why a transactional outbox, BullMQ and at-least-once delivery](#why-a-transactional-outbox-bullmq-and-at-least-once-delivery)
- [Security architecture](#security-architecture)
- [Local quickstart](#local-quickstart)
- [Full stack with Docker Compose](#full-stack-with-docker-compose)
- [Testing guide](#testing-guide)
- [Configuration](#configuration)
- [API overview](#api-overview)
- [Design notes and trade-offs](#design-notes-and-trade-offs)

---

## Features

| Area | What you get |
| --- | --- |
| **Capture** | Unguessable endpoint URLs (`/in/wh_…`, 96-bit). Accepts `GET POST PUT PATCH DELETE`, stores the exact raw bytes, headers, query, content type and source IP, and answers `202` only after the event is committed. Endpoints can be paused, given an expiry (`410 Gone` afterwards) or have their URL rotated. |
| **Inspect** | A split-pane Event Inspector with tabs for formatted JSON, raw body (base64 for binary), headers and query parameters. Filter by endpoint, method, full-text search and time range. New events appear live over Socket.IO. |
| **Deliver** | Fan-out to every active destination, HMAC-SHA256 signed. Up to 5 attempts with jittered exponential backoff; permanent failures (most 4xx) stop immediately. Each attempt records status, timing, response headers and the first 2 KB of the response body. |
| **Replay** | Re-send any captured event to one destination or all of them: the same original bytes, freshly signed. Retry or cancel individual deliveries, with double-click-safe server-side guards. |
| **Multi-tenant** | Workspaces with memberships. Every query is scoped to the active workspace, and other tenants' resources return `404`, never `403`. |
| **Operate** | Data retention (events older than 7 days, plus published outbox rows, are pruned). `/health` and `/ready` probes. Structured logs with correlation IDs and secret redaction. Container healthchecks. |

<details>
<summary>Dashboard pages</summary>

- **Overview**: event and delivery counters, a live activity feed, and a "send test webhook" panel.
- **Endpoints**: create, copy the URL, pause or resume, rotate the URL, delete.
- **Events**: the inspector, plus replay.
- **Destinations**: create (SSRF errors are explained inline), a one-time secret reveal, rotate secret, enable or disable.
- **Delivery History**: master-detail view with an attempt timeline, retry and cancel.
- **Settings**: workspace IDs and a copy-paste signature verification snippet.

</details>

---

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        P["Webhook providers<br/>(Stripe, GitHub, …)"]
        B["Browser<br/>React dashboard"]
    end

    subgraph Edge["web: Nginx"]
        N["SPA + reverse proxy<br/>/api · /in · /socket.io"]
    end

    subgraph API["api: Express 5 + Socket.IO"]
        I["Ingestion<br/>POST /in/:publicId"]
        R["REST /api/v1<br/>JWT + workspace scope"]
        S["Socket.IO<br/>room workspace:{id}"]
    end

    subgraph Data
        PG[("PostgreSQL 16<br/>events · deliveries<br/>OutboxEvent")]
        RD[("Redis<br/>BullMQ queues · rate limits<br/>Pub/Sub")]
    end

    subgraph Worker["worker"]
        D["Outbox dispatcher<br/>FOR UPDATE SKIP LOCKED"]
        Q["Delivery processor<br/>sign · SSRF-pin · POST"]
        T["Retention job<br/>BullMQ job scheduler"]
    end

    DST["Your destinations"]

    P -->|HTTP| N --> I
    B <-->|HTTPS + WS| N --> R & S
    I -->|"1 tx: event + deliveries + outbox"| PG
    R --> PG
    D -->|claim unpublished rows| PG
    D -->|"add job (deduped jobId)"| RD
    RD -->|job| Q
    Q -->|HMAC-signed POST| DST
    Q -->|attempts + status| PG
    Q -->|delivery.* events| RD
    RD -->|Pub/Sub bridge| S
    T -->|batched deletes| PG
```

### Request lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Prov as Provider
    participant API
    participant PG as PostgreSQL
    participant Disp as Outbox dispatcher
    participant Q as BullMQ (Redis)
    participant W as Delivery worker
    participant Dest as Destination

    Prov->>API: POST /in/wh_…
    API->>PG: BEGIN; insert IncomingEvent, Delivery×N (PENDING), OutboxEvent×N; COMMIT
    API-->>Prov: 202 {id}
    API-)API: Socket.IO "event.received" → dashboard
    loop every OUTBOX_POLL_INTERVAL_MS
        Disp->>PG: SELECT … WHERE published=false FOR UPDATE SKIP LOCKED
        Disp->>Q: add job (jobId = delivery-{id}-{outboxId})
        Disp->>PG: mark published, Delivery → QUEUED; COMMIT
    end
    Q->>W: job
    W->>PG: claim: UPDATE … SET status=PROCESSING WHERE status IN (claimable)
    W->>Dest: POST raw bytes + X-WebhookLab-Signature
    Dest-->>W: 2xx / 4xx / 5xx / timeout
    W->>PG: DeliveryAttempt + status (SUCCEEDED · RETRY_SCHEDULED · FAILED)
    W-)API: Redis Pub/Sub → Socket.IO "delivery.*"
```

### Delivery states

```mermaid
stateDiagram-v2
    [*] --> PENDING: event captured / replay / retry
    PENDING --> QUEUED: outbox published
    QUEUED --> PROCESSING: worker claims
    PROCESSING --> SUCCEEDED: 2xx
    PROCESSING --> RETRY_SCHEDULED: network error · timeout · 408 · 429 · 5xx
    RETRY_SCHEDULED --> PROCESSING: backoff elapsed
    PROCESSING --> FAILED: other 4xx/3xx, or attempts exhausted
    PENDING --> CANCELLED: cancel
    QUEUED --> CANCELLED: cancel
    RETRY_SCHEDULED --> CANCELLED: cancel
    SUCCEEDED --> PENDING: retry
    FAILED --> PENDING: retry
    CANCELLED --> PENDING: retry
```

### Monorepo layout

| Path | Package | Responsibility |
| --- | --- | --- |
| `apps/api` | `@webhooklab/api` | Express 5 REST API, ingestion, auth, Socket.IO, and the Redis to Socket.IO bridge |
| `apps/worker` | `@webhooklab/worker` | Outbox dispatcher, BullMQ delivery processor, retry policy, retention job |
| `apps/web` | `@webhooklab/web` | React 19 + Vite + Tailwind 4 dashboard |
| `packages/db` | `@webhooklab/db` | Prisma 6 schema and client singleton, plus test-database helpers |
| `packages/security` | `@webhooklab/security` | AES-256-GCM, HMAC signing and verification, SSRF classification and DNS pinning |
| `packages/shared` | `@webhooklab/shared` | Zod schemas, constants and realtime contracts shared by server and browser; Node-only env schemas are a separate entry (`/env`) |
| `tests/e2e` | `@webhooklab/e2e` | Playwright real-browser suite |
| `infrastructure/nginx` | | Web-tier Nginx config (SPA, proxy, security headers) |

---

## Why a transactional outbox, BullMQ and at-least-once delivery

**The problem.** Ingestion has to do two things: store the event in Postgres, and schedule its deliveries in Redis. Those are two systems, and no transaction spans both.

- *Write to Postgres, then enqueue:* a crash or a Redis outage between the two loses the delivery while the provider already holds a `202`.
- *Enqueue, then write:* the worker can pick up a job for an event that never committed.

**The outbox.** Ingestion writes the event, one `Delivery` row per active destination, and one `OutboxEvent` row per delivery, all **in a single Postgres transaction**. Redis isn't touched on the request path, so a Redis outage cannot fail or slow down ingestion. A separate dispatcher in the worker moves committed outbox rows into BullMQ:

1. It claims a batch with `SELECT … FOR UPDATE SKIP LOCKED`. Several dispatchers can run side by side without ever taking the same row.
2. It adds each job with a **deterministic job ID** (`delivery-{deliveryId}-{outboxId}`), which BullMQ deduplicates.
3. It marks the rows published and commits, but only if every enqueue succeeded. Redis writes have a timeout, so a dead Redis rolls the transaction back instead of holding row locks; the rows are retried with backoff.

A crash after step 2 and before step 3 re-adds the same job ID, which is a no-op. **No committed event is ever lost, and no job ever refers to uncommitted data.**

**BullMQ** provides durable, Redis-backed queues with delayed jobs and custom backoff strategies. On top of it, the worker:

- **Claims atomically.** `UPDATE Delivery SET status = 'PROCESSING' WHERE id = ? AND status IN (claimable)`. A duplicate job, a stale retry or a cancelled delivery simply finds nothing to claim. A `PROCESSING` row left behind by a crashed worker becomes claimable again after a staleness window.
- **Retries selectively.** Network errors, timeouts, DNS failures, `408`, `429` and `5xx` are retried. Anything else is a permanent failure (`UnrecoverableError`), because retrying a `400` only hammers the consumer.
- **Backs off with equal jitter.** It waits a random time in `[cap/2, cap]`, where `cap = min(max, base · 2^(n−1))`, which spreads out thundering herds after an outage.

**At-least-once, deliberately.** Exactly-once delivery over HTTP is impossible: if a consumer processes a request and the connection drops before its `200` arrives, the sender can't know. WebhookLab therefore guarantees *at least once*. Every request carries a stable `X-WebhookLab-Delivery` ID (and `X-WebhookLab-Event`, which is stable across replays) so consumers can deduplicate. That is the same contract Stripe and GitHub offer.

**Realtime without coupling.** The worker publishes `delivery.*` events on a Redis Pub/Sub channel. The API bridges them into the Socket.IO room `workspace:{id}`. The dashboard refetches over REST after any reconnect, so a dropped socket never leaves it stale.

---

## Security architecture

### SSRF protection with DNS pinning

Destinations are user-supplied URLs that the worker fetches. Without protection, that is a classic SSRF vector into private networks and cloud metadata. WebhookLab checks the URL at two points:

1. **On create and update**, the hostname is resolved and **every** returned address is classified. URLs with credentials or non-HTTP schemes are rejected. So is any address in a private, loopback, link-local/cloud-metadata (`169.254.0.0/16`), CGNAT, multicast, documentation or otherwise reserved range. IPv6 is covered too: unique-local, link-local, and IPv4-mapped, NAT64 and 6to4 addresses are judged by the IPv4 address they embed. The API answers `400 SSRF_BLOCKED` with the offending range.
2. **On every delivery attempt**, the address is resolved and validated again. The socket then connects to **exactly that validated IP** through a pinned `lookup`, with no connection reuse. This defeats DNS rebinding, where a hostname resolves to a public IP at validation time and to `127.0.0.1` a moment later. Redirects are never followed, responses are size-capped, and requests time out.

`ALLOW_PRIVATE_DESTINATIONS=true` relaxes only the private and loopback checks, for local demos. Metadata and reserved ranges stay blocked, and the setting is refused when `NODE_ENV=production`.

### Secrets at rest: AES-256-GCM

Signing secrets (`whsec_` + 256 random bits) are generated server-side and shown **once**, on create and on rotate. They are stored as AES-256-GCM ciphertext (`iv:tag:ciphertext`), with a fresh 96-bit IV per encryption and a full 128-bit auth tag. Tampered ciphertext fails to decrypt instead of producing garbage. The 32-byte key (`ENCRYPTION_KEY`) lives only in the API and worker environments. The browser bundle never imports `@webhooklab/security`.

### Signed deliveries: HMAC-SHA256

Every delivery carries:

| Header | Value |
| --- | --- |
| `X-WebhookLab-Signature` | `sha256=` + hex HMAC-SHA256(secret, `"{timestamp}." + rawBody`) |
| `X-WebhookLab-Timestamp` | Unix seconds at signing time. Reject old values to stop replays |
| `X-WebhookLab-Event` | Captured event ID (stable across replays) |
| `X-WebhookLab-Delivery` | Delivery ID (use it for de-duplication) |

The body is the **exact bytes** that were captured. Verify against the raw body, never against re-serialized JSON:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhookLab(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret: string, // whsec_...
  toleranceSec = 300,
): boolean {
  const signature = String(headers["x-webhooklab-signature"] ?? "");
  const timestamp = Number(headers["x-webhooklab-timestamp"]);
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature);
  if (!match || !Number.isInteger(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false; // stale or replayed

  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Express: keep the body raw on this route.
// app.post("/webhooks", express.raw({ type: "*/*" }), (req, res) => {
//   if (!verifyWebhookLab(req.body, req.headers, process.env.WEBHOOKLAB_SECRET!)) return res.sendStatus(401);
//   res.sendStatus(200);
// });
```

The E2E suite runs this exact check against a real delivery.

### Session cookie stripping

The dashboard authenticates with HttpOnly cookies. Cookies are scoped by host, **not by port**, and the ingestion URL lives on the same host as the dashboard. So any browser request a signed-in user makes to an ingestion URL (opening a `GET` link, say) would carry their session cookies, and capture would then store them in an event that every workspace member can read. Ingestion therefore **removes WebhookLab's own `access_token` and `refresh_token` cookies** from the captured headers and keeps every other cookie verbatim. The dashboard's test sender also uses `credentials: "omit"`. Tests cover both.

### Authentication and tenancy

- Passwords are hashed with bcrypt. Login runs in constant time for unknown emails, using a dummy hash.
- The JWT access token lives 15 minutes. The opaque refresh token lives 7 days and **rotates on every use**; only its HMAC is stored.
- Presenting an already-rotated refresh token means it leaked, so **all of the user's sessions are revoked**.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production. The refresh cookie is path-scoped to `/api/v1/auth`. Bearer tokens work for API clients.
- Every workspace-scoped query filters by `workspaceId`, including updates and deletes. A non-member gets `404`, so the API can't be used to probe which IDs exist.

### Defence in depth

- **Rate limits** (Redis-backed, shared across API replicas): ingestion per endpoint, auth per client IP.
- **Proxy awareness:** `TRUST_PROXY` controls which client IP the rate limits and the "Source IP" field see. Clients cannot spoof `X-Forwarded-For` beyond the configured hop count.
- **Logs** redact `Authorization`, cookies, provider signatures, passwords, tokens and secrets. Every log line carries a correlation ID, accepted from or echoed back as `X-Correlation-Id`.
- **Web tier** sends a strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options`, `nosniff`, `Referrer-Policy` and immutable caching for hashed assets.
- **Containers** run as non-root (`node` uid 1000, `nginx` uid 101), with no package manager or source code in the runtime images.

---

## Local quickstart

**Prerequisites:** Node 22, pnpm 12 (`corepack enable`), and Docker (for Postgres and Redis).

```bash
# 1. Configuration: one .env at the repo root, shared by API, worker and Prisma.
cp .env.example .env
#    Generate real secrets:
#      JWT_ACCESS_SECRET / JWT_REFRESH_SECRET:  openssl rand -hex 48
#      ENCRYPTION_KEY (64 hex chars):           openssl rand -hex 32

# 2. Infrastructure: Postgres on host port 5435, Redis on 6380 (no clash with 5432/6379).
docker compose up -d

# 3. Dependencies, schema, demo data.
pnpm install
pnpm db:push
pnpm db:seed        # idempotent: demo@webhooklab.dev / webhooklab-demo

# 4. Run all three (separate terminals).
pnpm dev:api        # http://localhost:4000
pnpm dev:worker
pnpm dev:web        # http://localhost:5173
```

Open <http://localhost:5173> and sign in with the demo account, or register a new one (a workspace is created for you). The Vite dev server proxies `/api`, `/in` and `/socket.io` to the API, so the browser sees one origin: cookies stay first-party and no CORS is involved.

Try it from a terminal:

```bash
curl -X POST "http://localhost:4000/in/<publicId>?source=curl" \
  -H 'content-type: application/json' -d '{"type":"order.paid","amount":4200}'
```

To deliver to a receiver on your own machine, set `ALLOW_PRIVATE_DESTINATIONS=true` in `.env` (development only).

---

## Full stack with Docker Compose

The production images are built and run behind a Compose profile, so plain `docker compose up -d` stays fast for local development:

```bash
cp .env.example .env              # then set real secrets (see above)
docker compose --profile full up --build
```

Open <http://localhost:8080> (`WEB_PORT` changes the port). The stack has six services:

| Service | Image | Notes |
| --- | --- | --- |
| `postgres` | `postgres:16-alpine` | Host port 5435, named volume |
| `redis` | `redis:alpine` | Host port 6380 |
| `migrate` | `apps/api/Dockerfile` (target `migrate`) | One-shot `prisma db push`; `api` and `worker` wait for it to exit successfully |
| `api` | `apps/api/Dockerfile` | esbuild bundle on `node:22-bookworm-slim`, non-root, healthcheck on `/ready`, `TRUST_PROXY=1`, not published to the host |
| `worker` | `apps/worker/Dockerfile` | Same base; healthcheck on a heartbeat file refreshed only while the queue consumer runs and Postgres answers; 30 s graceful stop |
| `web` | `apps/web/Dockerfile` | Vite build served by `nginx-unprivileged`; proxies `/api`, `/in` (streaming bodies) and `/socket.io` (WebSocket upgrade) to `api` |

Demo data inside the stack (it refuses to run under `NODE_ENV=production` unless you opt in):

```bash
docker compose --profile full run --rm --no-deps -e SEED_ALLOW_PRODUCTION=true api node dist/scripts/seed.js
```

Stop only the app tier and keep your dev databases: `docker compose --profile full rm -sf api worker web migrate`.

**How the images are built.** Each Dockerfile uses multi-stage builds:

1. **base:** Node with pnpm via corepack.
2. **deps:** `pnpm install --frozen-lockfile`. This layer is cached on the manifests alone and shared by all images.
3. **build:** esbuild bundles the app and its TypeScript workspace packages into one ESM file. `pnpm deploy --prod` then produces a `node_modules` that holds only `@prisma/client`, and `prisma generate` writes the client and the Debian OpenSSL 3 query engine into it.
4. **runtime:** slim Node with only `dist/` and that `node_modules`.

---

## Testing guide

| Command | What it runs | Needs |
| --- | --- | --- |
| `pnpm typecheck` | `tsc --noEmit` in every package (strict, `noUncheckedIndexedAccess`) | |
| `pnpm test` | Vitest: **security** (crypto, SSRF, signing; pure), **worker** (retry policy, HTTP client, retention against a real DB), **api** (Supertest + real Postgres and Redis: auth, tenancy, ingestion, outbox pipeline with a real worker, realtime, rate limits, seed) | Postgres + Redis |
| `pnpm test:e2e` | Playwright in a real browser, against the API, worker and production web build | Postgres + Redis + Chromium |
| `pnpm --filter @webhooklab/web build` | Production dashboard build | |

**Isolation.** Each suite creates and owns its database on your Postgres server: `webhooklab_test`, `webhooklab_worker_test` or `webhooklab_e2e_test`. The schema is synced with a plain `db push`, never a reset, and tables are truncated. The helpers refuse any database whose name doesn't end in `_test`, so a misconfigured run can't touch real data. The E2E run also uses its own Redis logical database (13). It flushes and truncates everything when it finishes, leaving no data behind.

**What the E2E suite covers** (`tests/e2e/specs`):

1. **Main flow:** register (workspace created automatically) → socket goes live → create an endpoint → send a webhook from outside the browser → it appears in the inspector **without a reload** → check JSON, raw, headers and query → create a destination (one-time secret reveal) → replay → the delivery settles live with a `200` attempt → the local receiver got the **exact original bytes** with a **valid signature** for the revealed secret.
2. **SSRF:** a cloud-metadata destination is refused with an explanation.
3. **Auth:** route guards, a wrong password, sign-out and sign-in.

**Browser.** No browser is downloaded. The suite uses `PLAYWRIGHT_CHROMIUM_PATH`, then `/usr/bin/chromium`, then Playwright's own browser if one is installed (`pnpm --filter @webhooklab/e2e exec playwright install chromium`, which is what CI does). Servers run on ports 4100 and 5180, so the suite can run alongside `pnpm dev`.

**CI** (`.github/workflows/ci.yml`, on push and PR) has three jobs:

- **verify:** frozen install, typecheck, Vitest against Postgres 16 and Redis 7 service containers, the web build, the app bundles, and Compose validation.
- **e2e:** Playwright, with its report uploaded on failure.
- **docker:** builds all images.

---

## Configuration

All variables live in the root `.env` (see `.env.example`). They are validated at startup with Zod; a bad config exits with a readable list of problems.

| Variable | Default | Used by | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` / `REDIS_URL` | | all | Connections |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | | api | At least 32 chars each, and different |
| `ENCRYPTION_KEY` | | api, worker | 64 hex chars (AES-256 key) |
| `APP_URL` / `API_URL` | | api | CORS origin, and the public base for ingestion URLs |
| `TRUST_PROXY` | `false` | api | `1` behind one reverse proxy; never more hops than exist |
| `MAX_REQUEST_SIZE` | `1048576` | api | Ingestion body limit (bytes) |
| `RATE_LIMIT_INGEST_PER_MIN` / `RATE_LIMIT_AUTH_PER_MIN` | `60` | api | Per endpoint / per IP |
| `ALLOW_PRIVATE_DESTINATIONS` | `false` | api, worker | Local demos only; refused in production |
| `WORKER_CONCURRENCY` | `5` | worker | Parallel deliveries |
| `DELIVERY_MAX_ATTEMPTS` / `DELIVERY_TIMEOUT_MS` | `5` / `5000` | worker | Retry budget, per-attempt timeout |
| `RETRY_BASE_DELAY_MS` / `RETRY_MAX_DELAY_MS` | `5000` / `300000` | worker | Backoff curve |
| `OUTBOX_POLL_INTERVAL_MS` / `OUTBOX_BATCH_SIZE` | `1000` / `100` | worker | Dispatcher cadence |
| `EVENT_RETENTION_DAYS` | `7` | worker | Delete events (with their deliveries and attempts) older than this |
| `OUTBOX_RETENTION_HOURS` | `24` | worker | Delete published outbox rows older than this |
| `RETENTION_INTERVAL_MS` | `3600000` | worker | How often the retention job runs |

**Retention details.** The sweep runs on a BullMQ job scheduler, so however many worker replicas exist, one of them handles each tick. It deletes in batches of 500 with `FOR UPDATE SKIP LOCKED`, so it never holds long locks or blocks ingestion. It never removes an event that still has a delivery in flight, and never touches unpublished outbox rows.

---

## API overview

Base path `/api/v1`. Success responses are `{ data }` (lists: `{ data, meta: { page, limit, total, totalPages } }`); errors are `{ error: { code, message, details? } }`. Workspace-scoped routes take an `x-workspace-id` header.

| Resource | Routes |
| --- | --- |
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/me` |
| Workspaces | `GET /workspaces` · `POST /workspaces` · `GET /workspaces/:id` · `GET /workspaces/:id/stats` |
| Endpoints | `GET/POST /endpoints` · `GET/PATCH/DELETE /endpoints/:id` · `POST /endpoints/:id/rotate-token` · `GET /endpoints/:id/events` |
| Events | `GET /events` (filters: `endpointId`, `method`, `search`, `from`, `to`) · `GET/DELETE /events/:id` · `POST /events/:id/replay` |
| Destinations | `GET/POST /destinations` · `GET/PATCH/DELETE /destinations/:id` · `POST /destinations/:id/rotate-secret` |
| Deliveries | `GET /deliveries` · `GET /deliveries/:id` · `GET /deliveries/:id/attempts` · `POST /deliveries/:id/retry` · `POST /deliveries/:id/cancel` |
| Ingestion | `GET POST PUT PATCH DELETE /in/:publicId` → `202 { data: { id, status: "received" } }` |
| Probes | `GET /health` (liveness) · `GET /ready` (Postgres + Redis) |

Socket.IO: emit `workspace:join` with `{ workspaceId }` to receive `event.received` and `delivery.queued | started | retrying | succeeded | failed | cancelled`.

---

## Design notes and trade-offs

- **`prisma db push` rather than migrations.** This kept schema iteration fast while the model settled. A production deployment would switch to `prisma migrate`, and the `migrate` container is already the place where that would run.
- **The outbox polls.** A dispatcher polling every second adds at most about a second of latency and needs no extra infrastructure. `LISTEN/NOTIFY` or logical replication (Debezium) would remove the poll at the cost of more moving parts.
- **At-least-once, not exactly-once.** Duplicates are possible by design (see above). Consumers should deduplicate on `X-WebhookLab-Delivery`.
- **Response bodies are capped at 2 KB per attempt.** That is enough to debug a failure without letting a hostile destination fill the database.
- **One shared Redis** serves queues, rate limits and Pub/Sub. At larger scale, queues and Pub/Sub would move to separate instances.
