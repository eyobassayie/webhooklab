import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { prisma, type DeliveryStatus } from "@webhooklab/db";
import { createWorkerRuntime } from "../src/runtime";
import { runRetention } from "../src/retention";

const silent = pino({ level: "silent" });
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-11-29T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let workspaceId: string;
let endpointId: string;
let destinationId: string;

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    `TRUNCATE "DeliveryAttempt", "Delivery", "OutboxEvent", "IncomingEvent", "Destination", "Endpoint", "Workspace" CASCADE`,
  );
  const ws = await prisma.workspace.create({ data: { name: "retention" } });
  workspaceId = ws.id;
  endpointId = (await prisma.endpoint.create({ data: { workspaceId, name: "ep", publicId: `wh_${randomUUID()}` } })).id;
  destinationId = (
    await prisma.destination.create({ data: { workspaceId, name: "dest", url: "https://example.com/hook", secretEncrypted: "x" } })
  ).id;
});

afterAll(async () => {
  await prisma.$executeRawUnsafe(
    `TRUNCATE "DeliveryAttempt", "Delivery", "OutboxEvent", "IncomingEvent", "Destination", "Endpoint", "Workspace" CASCADE`,
  );
});

async function event(receivedAt: Date, delivery?: { status: DeliveryStatus; attempts?: number }) {
  const created = await prisma.incomingEvent.create({
    data: {
      endpointId,
      workspaceId,
      method: "POST",
      headers: {},
      query: {},
      rawBody: Uint8Array.from(Buffer.from("{}")),
      receivedAt,
    },
  });
  if (delivery) {
    const d = await prisma.delivery.create({
      data: { eventId: created.id, destinationId, workspaceId, status: delivery.status, idempotencyKey: randomUUID() },
    });
    for (let n = 1; n <= (delivery.attempts ?? 0); n++) {
      await prisma.deliveryAttempt.create({ data: { deliveryId: d.id, attemptNumber: n, responseStatus: 500 } });
    }
  }
  return created.id;
}

const outbox = (createdAt: Date, published: boolean) =>
  prisma.outboxEvent.create({
    data: {
      aggregateType: "Delivery",
      aggregateId: randomUUID(),
      eventType: "delivery.requested",
      payload: {},
      published,
      publishedAt: published ? new Date(createdAt.getTime() + 1_000) : null,
      createdAt,
    },
  });

const ids = async () => (await prisma.incomingEvent.findMany({ select: { id: true } })).map((e) => e.id).sort();

describe("runRetention", () => {
  it("deletes events past the retention window, with their deliveries and attempts, and keeps recent ones", async () => {
    const expired = await event(ago(8 * DAY), { status: "FAILED", attempts: 3 });
    const expiredNoDelivery = await event(ago(30 * DAY));
    const recent = await event(ago(6 * DAY), { status: "SUCCEEDED", attempts: 1 });
    const fresh = await event(ago(1_000));

    const result = await runRetention({ prisma, logger: silent, eventRetentionDays: 7, outboxRetentionHours: 24, now: NOW });

    expect(result.eventsDeleted).toBe(2);
    expect(result.eventCutoff).toEqual(ago(7 * DAY));
    expect(await ids()).toEqual([recent, fresh].sort());
    // Cascade: nothing left pointing at the deleted events.
    expect(await prisma.delivery.count({ where: { eventId: { in: [expired, expiredNoDelivery] } } })).toBe(0);
    expect(await prisma.delivery.count()).toBe(1);
    expect(await prisma.deliveryAttempt.count()).toBe(1);
  });

  it("keeps an expired event while one of its deliveries is still in flight", async () => {
    const inFlight: DeliveryStatus[] = ["PENDING", "QUEUED", "PROCESSING", "RETRY_SCHEDULED"];
    const kept = [];
    for (const status of inFlight) kept.push(await event(ago(10 * DAY), { status }));
    const settled = await event(ago(10 * DAY), { status: "CANCELLED" });

    const result = await runRetention({ prisma, logger: silent, eventRetentionDays: 7, outboxRetentionHours: 24, now: NOW });

    expect(result.eventsDeleted).toBe(1);
    expect(await ids()).toEqual(kept.sort());
    expect(await prisma.incomingEvent.findUnique({ where: { id: settled } })).toBeNull();
  });

  it("deletes only old *published* outbox rows", async () => {
    const oldPublished = await outbox(ago(2 * DAY), true);
    const recentPublished = await outbox(ago(1 * HOUR), true);
    const oldUnpublished = await outbox(ago(3 * DAY), false);

    const result = await runRetention({ prisma, logger: silent, eventRetentionDays: 7, outboxRetentionHours: 24, now: NOW });

    expect(result.outboxDeleted).toBe(1);
    const left = (await prisma.outboxEvent.findMany({ select: { id: true } })).map((o) => o.id).sort();
    expect(left).toEqual([recentPublished.id, oldUnpublished.id].sort());
    expect(left).not.toContain(oldPublished.id);
  });

  it("works through more rows than one batch", async () => {
    for (let i = 0; i < 7; i++) await event(ago((8 + i) * DAY));
    for (let i = 0; i < 5; i++) await outbox(ago((2 + i) * DAY), true);
    const keep = await event(ago(DAY));

    const result = await runRetention({ prisma, logger: silent, eventRetentionDays: 7, outboxRetentionHours: 24, now: NOW, batchSize: 3 });

    expect(result).toMatchObject({ eventsDeleted: 7, outboxDeleted: 5 });
    expect(await ids()).toEqual([keep]);
    expect(await prisma.outboxEvent.count()).toBe(0);
  });

  it("is a no-op on an already clean database", async () => {
    const keep = await event(ago(DAY));
    const result = await runRetention({ prisma, logger: silent, eventRetentionDays: 7, outboxRetentionHours: 24, now: NOW });
    expect(result).toMatchObject({ eventsDeleted: 0, outboxDeleted: 0 });
    expect(await ids()).toEqual([keep]);
  });
});

describe("worker runtime retention schedule", () => {
  it("runs the sweep on its BullMQ job scheduler", async () => {
    const realNow = Date.now();
    const old = await event(new Date(realNow - 8 * DAY), { status: "SUCCEEDED", attempts: 1 });
    const recent = await event(new Date(realNow - DAY));

    const run = randomUUID();
    const runtime = createWorkerRuntime({
      redisUrl: process.env.REDIS_URL ?? "redis://localhost:6380",
      encryptionKey: "0".repeat(64),
      logger: silent,
      ssrf: {},
      concurrency: 1,
      maxAttempts: 1,
      retryBaseDelayMs: 10,
      retryMaxDelayMs: 10,
      timeoutMs: 1_000,
      outboxPollIntervalMs: 60_000,
      outboxBatchSize: 10,
      queueName: `test-deliveries-${run}`,
      retention: { eventRetentionDays: 7, outboxRetentionHours: 24, intervalMs: 60_000, queueName: `test-maintenance-${run}` },
    });
    try {
      runtime.start();
      const deadline = Date.now() + 10_000;
      while ((await prisma.incomingEvent.findUnique({ where: { id: old } })) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(await prisma.incomingEvent.findUnique({ where: { id: old } })).toBeNull();
      expect(await ids()).toEqual([recent]);
      // Upserting is idempotent: one scheduler, however often the runtime starts.
      expect(await runtime.maintenanceQueue!.getJobSchedulersCount()).toBe(1);
    } finally {
      await runtime.maintenanceQueue?.obliterate({ force: true });
      await runtime.queue.obliterate({ force: true });
      await runtime.stop();
    }
  });
});
