import type { Queue } from "bullmq";
import type { Logger } from "pino";
import type { PrismaClient } from "@webhooklab/db";
import { DeliveryJobSchema, OUTBOX_DELIVERY_REQUESTED, type DeliveryJobData } from "@webhooklab/shared";
import type { PublishDeliveryEvent } from "./events";

export interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  queue: Queue<DeliveryJobData>;
  publish: PublishDeliveryEvent;
  logger: Logger;
  batchSize: number;
  pollIntervalMs: number;
  /** BullMQ attempts per job (the retry budget of one dispatch). */
  maxAttempts: number;
  /** Abandon a Redis write after this long, so a dead Redis can't hold DB locks. */
  enqueueTimeoutMs?: number;
}

interface OutboxRow {
  id: string;
  eventType: string;
  payload: unknown;
}

const MAX_ERROR_BACKOFF_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Job id derived from the outbox row: re-publishing the same row is a no-op in BullMQ. */
export const jobIdFor = (deliveryId: string, outboxId: string) => `delivery-${deliveryId}-${outboxId}`;

/**
 * Moves committed OutboxEvent rows to BullMQ.
 *
 * Each batch runs in one Postgres transaction: rows are claimed with
 * FOR UPDATE SKIP LOCKED (so several dispatchers can run side by side), jobs
 * are added to Redis, and the rows are marked published only if every add
 * succeeded. If Redis is down the transaction rolls back, the rows stay
 * unpublished, and the loop retries with backoff until Redis returns. A crash
 * after the Redis write but before commit re-adds the same jobId, which BullMQ
 * deduplicates, and the delivery worker's status claim makes a duplicate harmless.
 */
export class OutboxDispatcher {
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;

  constructor(private readonly opts: OutboxDispatcherOptions) {}

  /** Publishes one batch. Returns the number of outbox rows handled. */
  async dispatchOnce(): Promise<number> {
    const { prisma, queue, logger, batchSize, maxAttempts, enqueueTimeoutMs = 5_000 } = this.opts;

    const result = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "eventType", "payload" FROM "OutboxEvent"
          WHERE "published" = false
          ORDER BY "createdAt", "id"
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED`;
        if (rows.length === 0) return { handled: 0, queued: [] };

        const jobs: { outboxId: string; data: DeliveryJobData }[] = [];
        for (const row of rows) {
          const parsed = DeliveryJobSchema.safeParse(row.payload);
          if (row.eventType !== OUTBOX_DELIVERY_REQUESTED || !parsed.success) {
            // Unprocessable rows are marked published so they can't block the queue forever.
            logger.error({ outboxId: row.id, eventType: row.eventType }, "skipping unprocessable outbox event");
            continue;
          }
          jobs.push({ outboxId: row.id, data: parsed.data });
        }

        await tx.outboxEvent.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { published: true, publishedAt: new Date() },
        });

        // PENDING → QUEUED. This also row-locks the deliveries until commit, so a
        // fast worker can't claim one before the transaction is final.
        const deliveryIds = jobs.map((j) => j.data.deliveryId);
        const queued =
          deliveryIds.length === 0
            ? []
            : await tx.$queryRaw<{ id: string; workspaceId: string; attemptCount: number }[]>`
                UPDATE "Delivery"
                SET "status" = 'QUEUED'::"DeliveryStatus", "updatedAt" = (now() AT TIME ZONE 'UTC')
                WHERE "id" = ANY(${deliveryIds}::uuid[]) AND "status" = 'PENDING'::"DeliveryStatus"
                RETURNING "id", "workspaceId", "attemptCount"`;

        await withTimeout(
          Promise.all(
            jobs.map(({ outboxId, data }) =>
              queue.add("deliver", data, {
                jobId: jobIdFor(data.deliveryId, outboxId),
                attempts: maxAttempts,
                backoff: { type: "exponential-jitter" },
                removeOnComplete: { age: 24 * 3600, count: 10_000 },
                removeOnFail: { age: 7 * 24 * 3600 },
              }),
            ),
          ),
          enqueueTimeoutMs,
          "enqueue",
        );

        return { handled: rows.length, queued };
      },
      { maxWait: 5_000, timeout: enqueueTimeoutMs + 10_000 },
    );

    for (const d of result.queued) {
      await this.opts.publish({
        type: "delivery.queued",
        deliveryId: d.id,
        workspaceId: d.workspaceId,
        status: "QUEUED",
        attemptCount: d.attemptCount,
      });
    }
    return result.handled;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
  }

  private async run(): Promise<void> {
    const { batchSize, pollIntervalMs, logger } = this.opts;
    let failures = 0;
    while (this.running) {
      let handled = 0;
      try {
        handled = await this.dispatchOnce();
        if (failures > 0) logger.info("outbox dispatch recovered");
        failures = 0;
      } catch (err) {
        failures++;
        logger.warn({ err, failures }, "outbox dispatch failed; will retry");
      }
      if (handled >= batchSize) continue; // more waiting: drain immediately
      const delay = failures === 0 ? pollIntervalMs : Math.min(pollIntervalMs * 2 ** failures, MAX_ERROR_BACKOFF_MS);
      await this.sleep(delay);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }
}
