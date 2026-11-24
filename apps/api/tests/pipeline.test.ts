import { randomUUID } from "node:crypto";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { pino } from "pino";
import { io as connect, type Socket } from "socket.io-client";
import { prisma, type DeliveryStatus } from "@webhooklab/db";
import { encryptSecret, generateSigningSecret, verifyWebhookSignature, type Resolver } from "@webhooklab/security";
import { SOCKET_EVENTS, type DeliveryEventPayload, type DeliveryJobData } from "@webhooklab/shared";
import { OutboxDispatcher, createWorkerRuntime, jobIdFor, type WorkerRuntime } from "@webhooklab/worker";
import { env } from "../src/env";
import { createServer } from "../src/server";
import { createEndpoint, expectError, registerUser, scoped, type RegisteredUser } from "./helpers";

const silent = pino({ level: "silent" });
const RUN = randomUUID();

// ─── helpers ─────────────────────────────────────────────────────────

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Inserts an event directly (no fan-out), for tests that drive the outbox by hand. */
async function insertEvent(user: RegisteredUser, body = '{"direct":true}') {
  const endpoint = await prisma.endpoint.create({
    data: { workspaceId: user.workspace.id, publicId: `wh_${randomUUID().replace(/-/g, "").slice(0, 24)}`, name: "direct" },
  });
  return prisma.incomingEvent.create({
    data: {
      endpointId: endpoint.id,
      workspaceId: user.workspace.id,
      method: "POST",
      headers: {},
      query: {},
      rawBody: Uint8Array.from(Buffer.from(body)),
      contentType: "application/json",
    },
  });
}

async function insertDestination(user: RegisteredUser, url: string, active = true) {
  const secret = generateSigningSecret();
  const destination = await prisma.destination.create({
    data: {
      workspaceId: user.workspace.id,
      name: `dest ${url}`,
      url,
      active,
      secretEncrypted: encryptSecret(secret, env.ENCRYPTION_KEY),
    },
  });
  return { ...destination, secret };
}

async function insertDelivery(eventId: string, destinationId: string, workspaceId: string, status: DeliveryStatus = "PENDING") {
  return prisma.delivery.create({
    data: { eventId, destinationId, workspaceId, status, idempotencyKey: `test:${randomUUID()}` },
  });
}

async function insertOutbox(deliveryId: string, workspaceId: string) {
  return prisma.outboxEvent.create({
    data: {
      aggregateType: "Delivery",
      aggregateId: deliveryId,
      eventType: "delivery.requested",
      payload: { deliveryId, workspaceId },
    },
  });
}

// ─── 1. Outbox dispatcher in isolation (no worker consuming) ─────────

describe("transactional outbox dispatcher", () => {
  const queueName = `webhook-deliveries-outbox-test-${RUN}`;
  let connection: Redis;
  let queue: Queue<DeliveryJobData>;
  const published: string[] = [];

  const dispatcher = (q: Queue<DeliveryJobData>, batchSize = 100) =>
    new OutboxDispatcher({
      prisma,
      queue: q,
      publish: async (m) => void published.push(`${m.type}:${m.deliveryId}`),
      logger: silent,
      batchSize,
      pollIntervalMs: 25,
      maxAttempts: 5,
      enqueueTimeoutMs: 1_000,
    });

  beforeAll(() => {
    connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    queue = new Queue<DeliveryJobData>(queueName, { connection });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  });

  async function pendingDelivery() {
    const user = await registerUser("outbox");
    const event = await insertEvent(user);
    const destination = await insertDestination(user, "https://93.184.215.14/hook");
    const delivery = await insertDelivery(event.id, destination.id, user.workspace.id);
    const outbox = await insertOutbox(delivery.id, user.workspace.id);
    return { user, delivery, outbox };
  }

  it("publishes an unpublished OutboxEvent to BullMQ, marks it published and the delivery QUEUED", async () => {
    const { user, delivery, outbox } = await pendingDelivery();

    expect(await dispatcher(queue).dispatchOnce()).toBeGreaterThanOrEqual(1);

    const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outbox.id } });
    expect(row.published).toBe(true);
    expect(row.publishedAt).toBeInstanceOf(Date);
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("QUEUED");

    const job = await queue.getJob(jobIdFor(delivery.id, outbox.id));
    expect(job).toBeDefined();
    // Identifiers only: no secret, URL or payload ever goes to Redis.
    expect(job!.data).toEqual({ deliveryId: delivery.id, workspaceId: user.workspace.id });
    expect(job!.opts.attempts).toBe(5);
    expect(published).toContain(`delivery.queued:${delivery.id}`);

    // Nothing left: a second pass is a no-op.
    expect(await dispatcher(queue).dispatchOnce()).toBe(0);
  });

  it("leaves rows unpublished while Redis is unreachable, then recovers when it is back", async () => {
    const { delivery, outbox } = await pendingDelivery();

    // A queue whose Redis is down (nothing listens on port 1; no reconnects).
    const deadConnection = new Redis("redis://127.0.0.1:1", {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    deadConnection.on("error", () => {});
    const deadQueue = new Queue<DeliveryJobData>(queueName, { connection: deadConnection });
    deadQueue.on("error", () => {});

    await expect(dispatcher(deadQueue).dispatchOnce()).rejects.toThrow();
    // Rolled back: still unpublished, still PENDING, nothing in the queue.
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outbox.id } })).published).toBe(false);
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("PENDING");
    expect(await queue.getJob(jobIdFor(delivery.id, outbox.id))).toBeUndefined();
    deadConnection.disconnect();

    // Redis "comes back": the same row is picked up and published.
    await dispatcher(queue).dispatchOnce();
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outbox.id } })).published).toBe(true);
    expect(await queue.getJob(jobIdFor(delivery.id, outbox.id))).toBeDefined();
  });

  it("concurrent dispatchers (SKIP LOCKED) publish each row exactly once", async () => {
    const user = await registerUser("outbox-concurrent");
    const event = await insertEvent(user);
    const destination = await insertDestination(user, "https://93.184.215.14/hook");
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const d = await insertDelivery(event.id, destination.id, user.workspace.id);
      await insertOutbox(d.id, user.workspace.id);
      ids.push(d.id);
    }

    const a = dispatcher(queue, 3);
    const b = dispatcher(queue, 3);
    const drain = async (d: OutboxDispatcher) => {
      let total = 0;
      for (let n = await d.dispatchOnce(); n > 0; n = await d.dispatchOnce()) total += n;
      return total;
    };
    const [na, nb] = await Promise.all([drain(a), drain(b)]);
    expect(na + nb).toBe(20);

    const queued = published.filter((p) => ids.some((id) => p === `delivery.queued:${id}`));
    expect(queued).toHaveLength(20);
    expect(new Set(queued).size).toBe(20);
  });
});

// ─── 2. Full pipeline: API → outbox → BullMQ worker → destination ────

type Step = { status: number; headers?: Record<string, string>; body?: string };
type Hit = { headers: IncomingHttpHeaders; body: Buffer };

describe("delivery pipeline", () => {
  let receiver: HttpServer;
  let receiverPort: number;
  const scripts = new Map<string, Step[]>();
  const hits = new Map<string, Hit[]>();

  let api: ReturnType<typeof createServer>;
  let apiUrl: string;
  let runtime: WorkerRuntime;
  const sockets: Socket[] = [];

  // The receiver lives on loopback. The worker here opts into private addresses
  // explicitly and reaches it through a fake DNS name, so the SSRF validation +
  // pinned-lookup path is exercised. Production uses ALLOW_PRIVATE_DESTINATIONS
  // (default false); metadata/link-local stays blocked either way (tested below).
  const resolver: Resolver = async (host) => {
    if (host === "receiver.test") return [{ address: "127.0.0.1", family: 4 }];
    throw new Error("ENOTFOUND");
  };

  /** A fresh receiver path that answers with `steps` in order (the last one repeats). */
  function route(...steps: Step[]) {
    const path = `/hooks/${randomUUID()}`;
    scripts.set(path, steps.length ? steps : [{ status: 200 }]);
    hits.set(path, []);
    return { path, url: `http://receiver.test:${receiverPort}${path}`, hits: () => hits.get(path)! };
  }

  beforeAll(async () => {
    receiver = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const path = req.url ?? "";
        hits.get(path)?.push({ headers: req.headers, body: Buffer.concat(chunks) });
        const steps = scripts.get(path) ?? [{ status: 404 }];
        const step = steps.length > 1 ? steps.shift()! : steps[0]!;
        res.writeHead(step.status, step.headers);
        res.end(step.body ?? `status ${step.status}`);
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    receiverPort = (receiver.address() as AddressInfo).port;

    api = createServer();
    await new Promise<void>((resolve) => api.httpServer.listen(0, resolve));
    apiUrl = `http://localhost:${(api.httpServer.address() as AddressInfo).port}`;
    await api.ready;

    runtime = createWorkerRuntime({
      redisUrl: env.REDIS_URL,
      encryptionKey: env.ENCRYPTION_KEY,
      logger: silent,
      ssrf: { allowPrivate: true, resolver },
      concurrency: 5,
      maxAttempts: 5,
      retryBaseDelayMs: 20,
      retryMaxDelayMs: 200,
      timeoutMs: 2_000,
      outboxPollIntervalMs: 25,
      outboxBatchSize: 50,
      queueName: `webhook-deliveries-test-${RUN}`,
    });
    runtime.start();
  });

  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    await runtime.queue.obliterate({ force: true }).catch(() => {});
    await runtime.stop();
    await api.close();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  });

  const http = () => request(api.httpServer);

  async function ingest(endpointPublicId: string, body: string, contentType = "application/json") {
    const res = await http().post(`/in/${endpointPublicId}`).set("Content-Type", contentType).send(body).expect(202);
    return res.body.data.id as string;
  }

  const deliveryFor = (eventId: string, destinationId: string) =>
    waitFor(() => prisma.delivery.findFirst({ where: { eventId, destinationId } }), "delivery row");

  const waitForStatus = (deliveryId: string, status: DeliveryStatus, timeoutMs?: number) =>
    waitFor(
      async () => {
        const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
        return d.status === status ? d : null;
      },
      `delivery ${deliveryId} to be ${status}`,
      timeoutMs,
    );

  const attempts = (deliveryId: string) =>
    prisma.deliveryAttempt.findMany({ where: { deliveryId }, orderBy: { attemptNumber: "asc" } });

  /** Socket client joined to the user's workspace, recording every delivery.* event. */
  async function listen(user: RegisteredUser) {
    const socket = connect(apiUrl, { auth: { token: user.accessToken }, transports: ["websocket"], reconnection: false, forceNew: true });
    sockets.push(socket);
    const events: { type: string; payload: DeliveryEventPayload }[] = [];
    socket.onAny((type: string, payload: DeliveryEventPayload) => {
      if (type.startsWith("delivery.")) events.push({ type, payload });
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    const ack = await socket.timeout(2_000).emitWithAck(SOCKET_EVENTS.JOIN_WORKSPACE, { workspaceId: user.workspace.id });
    expect(ack).toEqual({ ok: true });
    return events;
  }

  it("happy path: ingest → outbox → signed POST → attempt recorded → SUCCEEDED → socket delivery.succeeded", async () => {
    const a = await registerUser("pipe-happy");
    const events = await listen(a);
    const ep = await createEndpoint(a);
    const target = route({ status: 200, headers: { "x-request-id": "rcv-1" }, body: "thanks" });
    const destination = await insertDestination(a, target.url);

    const body = '{\n  "type": "order.created",  "amount": 4200 }\n';
    const eventId = await ingest(ep.publicId, body);
    const delivery = await deliveryFor(eventId, destination.id);
    expect(delivery.idempotencyKey).toBe(`${eventId}:${destination.id}`);

    const done = await waitForStatus(delivery.id, "SUCCEEDED");
    expect(done.attemptCount).toBe(1);

    // The destination got the exact bytes with a valid signature.
    expect(target.hits()).toHaveLength(1);
    const hit = target.hits()[0]!;
    expect(hit.body.equals(Buffer.from(body))).toBe(true);
    expect(hit.headers["content-type"]).toBe("application/json");
    expect(hit.headers["x-webhooklab-event"]).toBe(eventId);
    expect(hit.headers["x-webhooklab-delivery"]).toBe(delivery.id);
    expect(hit.headers["x-webhooklab-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(
      verifyWebhookSignature({
        secret: destination.secret,
        body: hit.body,
        signature: hit.headers["x-webhooklab-signature"] as string,
        timestamp: hit.headers["x-webhooklab-timestamp"] as string,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        secret: generateSigningSecret(),
        body: hit.body,
        signature: hit.headers["x-webhooklab-signature"] as string,
        timestamp: hit.headers["x-webhooklab-timestamp"] as string,
      }),
    ).toBe(false);

    const [attempt, ...rest] = await attempts(delivery.id);
    expect(rest).toHaveLength(0);
    expect(attempt).toMatchObject({
      attemptNumber: 1,
      responseStatus: 200,
      responseBody: "thanks",
      errorMessage: null,
      responseHeaders: expect.objectContaining({ "x-request-id": "rcv-1" }),
    });
    expect(attempt!.durationMs).toBeGreaterThanOrEqual(0);
    expect(attempt!.completedAt!.getTime()).toBeGreaterThanOrEqual(attempt!.startedAt.getTime());

    const succeeded = await waitFor(
      async () => events.find((e) => e.type === "delivery.succeeded" && e.payload.deliveryId === delivery.id),
      "socket delivery.succeeded",
    );
    expect(succeeded.payload).toEqual({
      deliveryId: delivery.id,
      workspaceId: a.workspace.id,
      status: "SUCCEEDED",
      attemptCount: 1,
    });
    const types = events.filter((e) => e.payload.deliveryId === delivery.id).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["delivery.queued", "delivery.started", "delivery.succeeded"]));
  });

  it("fans out to every active destination (and skips inactive ones) in one transaction", async () => {
    const a = await registerUser("pipe-fanout");
    const ep = await createEndpoint(a);
    const one = route();
    const two = route();
    const off = route();
    const d1 = await insertDestination(a, one.url);
    const d2 = await insertDestination(a, two.url);
    await insertDestination(a, off.url, false);

    const eventId = await ingest(ep.publicId, "fan-out");
    const deliveries = await prisma.delivery.findMany({ where: { eventId } });
    expect(deliveries.map((d) => d.destinationId).sort()).toEqual([d1.id, d2.id].sort());

    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: { in: deliveries.map((d) => d.id) } } });
    expect(outbox).toHaveLength(2);
    for (const row of outbox) {
      expect(row.eventType).toBe("delivery.requested");
      expect(row.payload).toEqual({ deliveryId: row.aggregateId, workspaceId: a.workspace.id });
    }

    await Promise.all(deliveries.map((d) => waitForStatus(d.id, "SUCCEEDED")));
    expect(one.hits()).toHaveLength(1);
    expect(two.hits()).toHaveLength(1);
    expect(off.hits()).toHaveLength(0);
  });

  it("retries 500s with backoff and succeeds on attempt 3", async () => {
    const a = await registerUser("pipe-retry");
    const events = await listen(a);
    const ep = await createEndpoint(a);
    const target = route({ status: 500 }, { status: 500 }, { status: 200 });
    const destination = await insertDestination(a, target.url);

    const delivery = await deliveryFor(await ingest(ep.publicId, "retry me"), destination.id);
    const done = await waitForStatus(delivery.id, "SUCCEEDED");
    expect(done.attemptCount).toBe(3);

    const rows = await attempts(delivery.id);
    expect(rows.map((r) => [r.attemptNumber, r.responseStatus])).toEqual([
      [1, 500],
      [2, 500],
      [3, 200],
    ]);
    expect(rows[0]!.errorMessage).toBe("HTTP 500");
    expect(target.hits()).toHaveLength(3);
    await waitFor(
      async () => events.filter((e) => e.type === "delivery.retrying" && e.payload.deliveryId === delivery.id).length === 2,
      "two delivery.retrying events",
    );
  });

  it("fails permanently on 400 without retrying", async () => {
    const a = await registerUser("pipe-400");
    const ep = await createEndpoint(a);
    const target = route({ status: 400, body: "bad payload" });
    const destination = await insertDestination(a, target.url);

    const delivery = await deliveryFor(await ingest(ep.publicId, "{}"), destination.id);
    await waitForStatus(delivery.id, "FAILED");
    await sleep(400); // far beyond the test backoff: any retry would have happened by now

    const rows = await attempts(delivery.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attemptNumber: 1, responseStatus: 400, responseBody: "bad payload", errorMessage: "HTTP 400" });
    expect(target.hits()).toHaveLength(1);
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).attemptCount).toBe(1);
  });

  it("marks FAILED after exhausting all 5 attempts on retryable errors", async () => {
    const a = await registerUser("pipe-exhaust");
    const events = await listen(a);
    const ep = await createEndpoint(a);
    const target = route({ status: 503 });
    const destination = await insertDestination(a, target.url);

    const delivery = await deliveryFor(await ingest(ep.publicId, "x"), destination.id);
    const failed = await waitForStatus(delivery.id, "FAILED");
    expect(failed.attemptCount).toBe(5);
    await sleep(300);
    expect(await attempts(delivery.id)).toHaveLength(5);
    expect(target.hits()).toHaveLength(5);
    await waitFor(async () => events.some((e) => e.type === "delivery.failed" && e.payload.attemptCount === 5), "delivery.failed");
  });

  it("does not follow a 302 to cloud metadata: one attempt, FAILED", async () => {
    const a = await registerUser("pipe-redirect");
    const ep = await createEndpoint(a);
    const target = route({ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    const destination = await insertDestination(a, target.url);

    const delivery = await deliveryFor(await ingest(ep.publicId, "x"), destination.id);
    await waitForStatus(delivery.id, "FAILED");
    await sleep(300);

    const rows = await attempts(delivery.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      responseStatus: 302,
      errorMessage: "HTTP 302: redirects are not followed",
      responseHeaders: expect.objectContaining({ location: "http://169.254.169.254/latest/meta-data/" }),
    });
    expect(target.hits()).toHaveLength(1);
  });

  it("re-checks SSRF at delivery time: a metadata destination fails permanently without a request", async () => {
    const a = await registerUser("pipe-ssrf");
    const ep = await createEndpoint(a);
    // Inserted directly: the API would have refused this URL.
    const destination = await insertDestination(a, "http://169.254.169.254/latest/meta-data/");

    const delivery = await deliveryFor(await ingest(ep.publicId, "x"), destination.id);
    await waitForStatus(delivery.id, "FAILED");
    await sleep(300);
    const rows = await attempts(delivery.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.responseStatus).toBeNull();
    expect(rows[0]!.errorMessage).toMatch(/non-public address/);
  });

  it("skips a delivery that was cancelled before the worker got to it", async () => {
    const a = await registerUser("pipe-skip");
    const target = route();
    const destination = await insertDestination(a, target.url);
    const event = await insertEvent(a);
    const delivery = await insertDelivery(event.id, destination.id, a.workspace.id, "CANCELLED");
    const outbox = await insertOutbox(delivery.id, a.workspace.id);

    const job = await waitFor(() => runtime.queue.getJob(jobIdFor(delivery.id, outbox.id)), "job to be enqueued");
    await waitFor(async () => (await job.getState()) === "completed", "job to complete");
    expect(await job.getState()).toBe("completed");
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("CANCELLED");
    expect(await attempts(delivery.id)).toHaveLength(0);
    expect(target.hits()).toHaveLength(0);
  });

  // ─── Deliveries API ────────────────────────────────────────────────

  describe("/api/v1/deliveries", () => {
    it("lists newest first with filters and pagination, never exposing secrets", async () => {
      const a = await registerUser("dl-list");
      const ep = await createEndpoint(a);
      const ok = route({ status: 200 });
      const bad = route({ status: 400 });
      const dOk = await insertDestination(a, ok.url);
      const dBad = await insertDestination(a, bad.url);

      const e1 = await ingest(ep.publicId, "one");
      const e2 = await ingest(ep.publicId, "two");
      const all = await prisma.delivery.findMany({ where: { eventId: { in: [e1, e2] } } });
      expect(all).toHaveLength(4);
      await Promise.all(all.map((d) => waitForStatus(d.id, d.destinationId === dOk.id ? "SUCCEEDED" : "FAILED")));

      const page = await http().get("/api/v1/deliveries?limit=3").set(scoped(a));
      expect(page.status).toBe(200);
      expect(page.body.meta).toEqual({ page: 1, limit: 3, total: 4, totalPages: 2 });
      expect(page.body.data).toHaveLength(3);
      const created = page.body.data.map((d: { createdAt: string }) => d.createdAt);
      expect([...created].sort().reverse()).toEqual(created);
      expect(page.body.data[0]).toMatchObject({
        destination: { id: expect.any(String), name: expect.any(String), url: expect.any(String) },
        event: { id: expect.any(String), method: "POST" },
        lastResponseStatus: expect.any(Number),
      });
      const failedRow = page.body.data.find((d: { destinationId: string }) => d.destinationId === dBad.id);
      expect(failedRow.lastResponseStatus).toBe(400);
      expect(JSON.stringify(page.body)).not.toMatch(/secret/i);

      const failed = await http().get("/api/v1/deliveries?status=FAILED").set(scoped(a));
      expect(failed.body.data.map((d: { destinationId: string }) => d.destinationId)).toEqual([dBad.id, dBad.id]);

      const byDest = await http().get(`/api/v1/deliveries?destinationId=${dOk.id}`).set(scoped(a));
      expect(byDest.body.meta.total).toBe(2);
      const byEvent = await http().get(`/api/v1/deliveries?eventId=${e1}`).set(scoped(a));
      expect(byEvent.body.meta.total).toBe(2);
      expectError(await http().get("/api/v1/deliveries?status=NOPE").set(scoped(a)), 400, "VALIDATION_ERROR");
    });

    it("returns details (with event + destination, no secret) and ordered attempts", async () => {
      const a = await registerUser("dl-detail");
      const ep = await createEndpoint(a);
      const target = route({ status: 502 }, { status: 200 });
      const destination = await insertDestination(a, target.url);
      const eventId = await ingest(ep.publicId, "detail");
      const delivery = await deliveryFor(eventId, destination.id);
      await waitForStatus(delivery.id, "SUCCEEDED");

      const detail = await http().get(`/api/v1/deliveries/${delivery.id}`).set(scoped(a));
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        id: delivery.id,
        status: "SUCCEEDED",
        attemptCount: 2,
        event: { id: eventId, endpointId: ep.id, contentType: "application/json" },
        destination: { id: destination.id, url: target.url, active: true },
        lastAttempt: { attemptNumber: 2, responseStatus: 200 },
      });
      expect(JSON.stringify(detail.body)).not.toMatch(/secret/i);

      const list = await http().get(`/api/v1/deliveries/${delivery.id}/attempts`).set(scoped(a));
      expect(list.body.data.map((x: { attemptNumber: number; responseStatus: number }) => [x.attemptNumber, x.responseStatus])).toEqual([
        [1, 502],
        [2, 200],
      ]);
    });

    it("manual retry re-queues a FAILED delivery through the outbox", async () => {
      const a = await registerUser("dl-retry");
      const ep = await createEndpoint(a);
      const target = route({ status: 400 }, { status: 200 });
      const destination = await insertDestination(a, target.url);
      const delivery = await deliveryFor(await ingest(ep.publicId, "again"), destination.id);
      await waitForStatus(delivery.id, "FAILED");

      const res = await http().post(`/api/v1/deliveries/${delivery.id}/retry`).set(scoped(a));
      expect(res.status).toBe(202);
      expect(res.body.data).toMatchObject({ id: delivery.id, status: expect.stringMatching(/PENDING|QUEUED|PROCESSING|SUCCEEDED/) });

      const done = await waitForStatus(delivery.id, "SUCCEEDED");
      expect(done.attemptCount).toBe(2);
      expect((await attempts(delivery.id)).map((r) => [r.attemptNumber, r.responseStatus])).toEqual([
        [1, 400],
        [2, 200],
      ]);
      expect(await prisma.outboxEvent.count({ where: { aggregateId: delivery.id } })).toBe(2);
    });

    it("rejects retrying an already-queued delivery with 409 DELIVERY_ALREADY_QUEUED", async () => {
      const a = await registerUser("dl-retry-queued");
      const destination = await insertDestination(a, route().url);
      const event = await insertEvent(a);
      for (const status of ["PENDING", "QUEUED", "RETRY_SCHEDULED"] as const) {
        const d = await insertDelivery(event.id, destination.id, a.workspace.id, status);
        expectError(await http().post(`/api/v1/deliveries/${d.id}/retry`).set(scoped(a)), 409, "DELIVERY_ALREADY_QUEUED");
        expect(await prisma.outboxEvent.count({ where: { aggregateId: d.id } })).toBe(0);
        expect((await prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).status).toBe(status);
      }
    });

    it("a double-clicked retry enqueues exactly once", async () => {
      const a = await registerUser("dl-retry-double");
      const target = route({ status: 200 });
      const destination = await insertDestination(a, target.url);
      const event = await insertEvent(a);
      const d = await insertDelivery(event.id, destination.id, a.workspace.id, "FAILED");

      const results = await Promise.all(
        Array.from({ length: 5 }, () => http().post(`/api/v1/deliveries/${d.id}/retry`).set(scoped(a))),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([202, 409, 409, 409, 409]);
      for (const r of results.filter((x) => x.status === 409)) {
        expect(["DELIVERY_ALREADY_QUEUED", "DELIVERY_IN_PROGRESS"]).toContain(r.body.error.code);
      }
      expect(await prisma.outboxEvent.count({ where: { aggregateId: d.id } })).toBe(1);
      await waitForStatus(d.id, "SUCCEEDED");
      expect(target.hits()).toHaveLength(1);
    });

    it("rejects retrying a delivery that is PROCESSING with 409", async () => {
      const a = await registerUser("dl-retry-busy");
      const destination = await insertDestination(a, route().url);
      const event = await insertEvent(a);
      const delivery = await insertDelivery(event.id, destination.id, a.workspace.id, "PROCESSING");

      expectError(await http().post(`/api/v1/deliveries/${delivery.id}/retry`).set(scoped(a)), 409, "DELIVERY_IN_PROGRESS");
      expect(await prisma.outboxEvent.count({ where: { aggregateId: delivery.id } })).toBe(0);
    });

    it("cancels PENDING/QUEUED/RETRY_SCHEDULED deliveries only, and notifies sockets", async () => {
      const a = await registerUser("dl-cancel");
      const events = await listen(a);
      const destination = await insertDestination(a, route().url);
      const event = await insertEvent(a);

      for (const status of ["PENDING", "QUEUED", "RETRY_SCHEDULED"] as const) {
        const d = await insertDelivery(event.id, destination.id, a.workspace.id, status);
        const res = await http().post(`/api/v1/deliveries/${d.id}/cancel`).set(scoped(a));
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ id: d.id, status: "CANCELLED" });
        expectError(await http().post(`/api/v1/deliveries/${d.id}/cancel`).set(scoped(a)), 409, "DELIVERY_NOT_CANCELLABLE");
        await waitFor(async () => events.some((e) => e.type === "delivery.cancelled" && e.payload.deliveryId === d.id), "delivery.cancelled");
      }
      for (const status of ["PROCESSING", "SUCCEEDED", "FAILED"] as const) {
        const d = await insertDelivery(event.id, destination.id, a.workspace.id, status);
        expectError(await http().post(`/api/v1/deliveries/${d.id}/cancel`).set(scoped(a)), 409, "DELIVERY_NOT_CANCELLABLE");
      }
    });
  });

  describe("POST /api/v1/events/:id/replay", () => {
    it("replays to one destination, idempotently by key", async () => {
      const a = await registerUser("replay");
      const ep = await createEndpoint(a);
      const target = route();
      const destination = await insertDestination(a, target.url);
      const body = '{"replay": true}';
      const eventId = await ingest(ep.publicId, body);
      const original = await deliveryFor(eventId, destination.id);
      await waitForStatus(original.id, "SUCCEEDED");

      const first = await http()
        .post(`/api/v1/events/${eventId}/replay`)
        .set(scoped(a))
        .send({ destinationId: destination.id, idempotencyKey: "replay-1" });
      expect(first.status).toBe(201);
      expect(first.body.data).toHaveLength(1);
      const replayed = first.body.data[0];
      expect(replayed).toMatchObject({ eventId, destinationId: destination.id, status: "PENDING" });
      expect(replayed.id).not.toBe(original.id);

      const again = await http()
        .post(`/api/v1/events/${eventId}/replay`)
        .set(scoped(a))
        .send({ destinationId: destination.id, idempotencyKey: "replay-1" });
      expect(again.status).toBe(200);
      expect(again.body.data.map((d: { id: string }) => d.id)).toEqual([replayed.id]);

      await waitForStatus(replayed.id, "SUCCEEDED");
      expect(target.hits()).toHaveLength(2);
      expect(target.hits()[1]!.body.toString()).toBe(body);
      expect(target.hits()[1]!.headers["x-webhooklab-delivery"]).toBe(replayed.id);

      // Without a key, every replay is a new delivery.
      const fresh = await http().post(`/api/v1/events/${eventId}/replay`).set(scoped(a)).send({ destinationId: destination.id });
      expect(fresh.status).toBe(201);
      expect(fresh.body.data[0].id).not.toBe(replayed.id);
      await waitForStatus(fresh.body.data[0].id, "SUCCEEDED");
    });

    it("replays to every active destination when none is given", async () => {
      const a = await registerUser("replay-all");
      const one = await insertDestination(a, route().url);
      const two = await insertDestination(a, route().url);
      await insertDestination(a, route().url, false);
      const event = await insertEvent(a);

      const res = await http().post(`/api/v1/events/${event.id}/replay`).set(scoped(a)).send({});
      expect(res.status).toBe(201);
      expect(res.body.data.map((d: { destinationId: string }) => d.destinationId).sort()).toEqual([one.id, two.id].sort());
      await Promise.all(res.body.data.map((d: { id: string }) => waitForStatus(d.id, "SUCCEEDED")));
    });

    it("rejects inactive destinations and workspaces without destinations", async () => {
      const a = await registerUser("replay-reject");
      const event = await insertEvent(a);
      expectError(await http().post(`/api/v1/events/${event.id}/replay`).set(scoped(a)).send({}), 409, "NO_ACTIVE_DESTINATIONS");
      const inactive = await insertDestination(a, route().url, false);
      expectError(
        await http().post(`/api/v1/events/${event.id}/replay`).set(scoped(a)).send({ destinationId: inactive.id }),
        409,
        "DESTINATION_INACTIVE",
      );
    });

    it("namespaces idempotency keys per workspace", async () => {
      const a = await registerUser("replay-key-a");
      const b = await registerUser("replay-key-b");
      const da = await insertDestination(a, route().url);
      const db = await insertDestination(b, route().url);
      const ea = await insertEvent(a);
      const eb = await insertEvent(b);

      const ra = await http().post(`/api/v1/events/${ea.id}/replay`).set(scoped(a)).send({ destinationId: da.id, idempotencyKey: "same" });
      const rb = await http().post(`/api/v1/events/${eb.id}/replay`).set(scoped(b)).send({ destinationId: db.id, idempotencyKey: "same" });
      expect(ra.status).toBe(201);
      expect(rb.status).toBe(201);
      expect(rb.body.data[0].id).not.toBe(ra.body.data[0].id);
      expect(rb.body.data[0].workspaceId).toBe(b.workspace.id);
    });
  });

  describe("tenant isolation", () => {
    it("User A gets 404 on User B's deliveries, attempts, retry, cancel and replay", async () => {
      const a = await registerUser("iso-a");
      const b = await registerUser("iso-b");
      const ep = await createEndpoint(b);
      const bDestination = await insertDestination(b, route({ status: 400 }).url);
      const bEvent = await ingest(ep.publicId, "b's data");
      const bDelivery = await deliveryFor(bEvent, bDestination.id);
      await waitForStatus(bDelivery.id, "FAILED");
      await insertDestination(a, route().url);
      const aEvent = await insertEvent(a);

      const asA = scoped(a);
      const list = await http().get("/api/v1/deliveries").set(asA);
      expect(list.body.data.map((d: { id: string }) => d.id)).not.toContain(bDelivery.id);
      expect((await http().get(`/api/v1/deliveries?eventId=${bEvent}`).set(asA)).body.meta.total).toBe(0);
      expectError(await http().get(`/api/v1/deliveries/${bDelivery.id}`).set(asA), 404, "NOT_FOUND");
      expectError(await http().get(`/api/v1/deliveries/${bDelivery.id}/attempts`).set(asA), 404, "NOT_FOUND");
      expectError(await http().post(`/api/v1/deliveries/${bDelivery.id}/retry`).set(asA), 404, "NOT_FOUND");
      expectError(await http().post(`/api/v1/deliveries/${bDelivery.id}/cancel`).set(asA), 404, "NOT_FOUND");
      expectError(await http().post(`/api/v1/events/${bEvent}/replay`).set(asA).send({}), 404, "NOT_FOUND");
      // A's own event cannot be replayed into B's destination.
      expectError(
        await http().post(`/api/v1/events/${aEvent.id}/replay`).set(asA).send({ destinationId: bDestination.id }),
        404,
        "NOT_FOUND",
      );
      // Claiming B's workspace via the header fails membership.
      expectError(await http().get(`/api/v1/deliveries/${bDelivery.id}`).set(scoped(a, b.workspace.id)), 404, "NOT_FOUND");

      // B's delivery is untouched.
      const after = await prisma.delivery.findUniqueOrThrow({ where: { id: bDelivery.id } });
      expect(after.status).toBe("FAILED");
      expect(await prisma.outboxEvent.count({ where: { aggregateId: bDelivery.id } })).toBe(1);
      expect(await prisma.delivery.count({ where: { destinationId: bDestination.id } })).toBe(1);
    });
  });
});
