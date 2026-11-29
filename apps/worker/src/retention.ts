import type { Logger } from "pino";
import type { PrismaClient } from "@webhooklab/db";

export interface RetentionOptions {
  prisma: PrismaClient;
  logger: Logger;
  /** Events received before now - eventRetentionDays are deleted. */
  eventRetentionDays: number;
  /** Published outbox rows older than this are deleted. */
  outboxRetentionHours: number;
  /** Rows per DELETE statement, so one sweep never holds long locks. */
  batchSize?: number;
  now?: Date;
}

export interface RetentionResult {
  eventCutoff: Date;
  outboxCutoff: Date;
  eventsDeleted: number;
  outboxDeleted: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Deletes expired data in small batches:
 *
 * - IncomingEvent rows older than the retention window. Deliveries and their
 *   attempts go with them through ON DELETE CASCADE. An event that still has a
 *   delivery in flight (PENDING, QUEUED, PROCESSING, RETRY_SCHEDULED) is kept
 *   until that delivery settles, so a late replay of an old event can't lose its
 *   payload under the worker. Rows locked by another transaction are skipped and
 *   picked up on the next run.
 * - Published OutboxEvent rows older than their (much shorter) window. Unpublished
 *   rows are never touched: they are work the dispatcher still owes.
 *
 * Safe to run concurrently with ingestion, delivery and other sweeps.
 */
export async function runRetention(opts: RetentionOptions): Promise<RetentionResult> {
  const { prisma, logger, batchSize = 500 } = opts;
  const now = opts.now ?? new Date();
  const eventCutoff = new Date(now.getTime() - opts.eventRetentionDays * DAY_MS);
  const outboxCutoff = new Date(now.getTime() - opts.outboxRetentionHours * HOUR_MS);

  let eventsDeleted = 0;
  for (;;) {
    const n = await prisma.$executeRaw`
      DELETE FROM "IncomingEvent" WHERE "id" IN (
        SELECT e."id" FROM "IncomingEvent" e
        WHERE e."receivedAt" < ${eventCutoff}
          AND NOT EXISTS (
            SELECT 1 FROM "Delivery" d
            WHERE d."eventId" = e."id"
              AND d."status" IN ('PENDING', 'QUEUED', 'PROCESSING', 'RETRY_SCHEDULED')
          )
        ORDER BY e."receivedAt"
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )`;
    eventsDeleted += n;
    if (n < batchSize) break;
  }

  let outboxDeleted = 0;
  for (;;) {
    // createdAt <= publishedAt, so the createdAt bound only narrows the scan to
    // the (published, createdAt) index without changing the result.
    const n = await prisma.$executeRaw`
      DELETE FROM "OutboxEvent" WHERE "id" IN (
        SELECT "id" FROM "OutboxEvent"
        WHERE "published" = true
          AND "createdAt" < ${outboxCutoff}
          AND "publishedAt" < ${outboxCutoff}
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )`;
    outboxDeleted += n;
    if (n < batchSize) break;
  }

  const result = { eventCutoff, outboxCutoff, eventsDeleted, outboxDeleted };
  logger.info(result, "retention sweep finished");
  return result;
}
