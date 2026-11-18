import { UnrecoverableError, type Job } from "bullmq";
import type { Logger } from "pino";
import type { DeliveryStatus, Prisma, PrismaClient } from "@webhooklab/db";
import { decryptSecret, signWebhook, type SsrfOptions } from "@webhooklab/security";
import {
  DeliveryJobSchema,
  SIGNATURE_HEADERS,
  type DeliveryEventType,
  type DeliveryJobData,
} from "@webhooklab/shared";
import type { PublishDeliveryEvent } from "./events";
import { postWebhook, type HttpResult } from "./http-client";
import { classify, type Outcome } from "./retry-policy";

export interface ProcessorDeps {
  prisma: PrismaClient;
  publish: PublishDeliveryEvent;
  logger: Logger;
  encryptionKey: string;
  timeoutMs: number;
  ssrf: SsrfOptions;
  /** A PROCESSING delivery untouched for this long is assumed orphaned by a crashed worker. */
  staleProcessingMs: number;
}

export type ProcessResult =
  | { status: "SUCCEEDED"; attemptNumber: number }
  | { skipped: DeliveryStatus | "MISSING" };

const CLAIMABLE: DeliveryStatus[] = ["PENDING", "QUEUED", "RETRY_SCHEDULED"];

const EVENT_FOR_STATUS: Partial<Record<DeliveryStatus, DeliveryEventType>> = {
  SUCCEEDED: "delivery.succeeded",
  RETRY_SCHEDULED: "delivery.retrying",
  FAILED: "delivery.failed",
};

export function createDeliveryProcessor(deps: ProcessorDeps) {
  const { prisma, publish, logger, encryptionKey, timeoutMs, ssrf, staleProcessingMs } = deps;

  return async function processDelivery(job: Job<DeliveryJobData>): Promise<ProcessResult> {
    const { deliveryId } = DeliveryJobSchema.parse(job.data);
    const log = logger.child({ deliveryId, jobId: job.id, jobAttempt: job.attemptsMade + 1 });

    // Atomic claim: exactly one worker moves a delivery into PROCESSING. Cancelled,
    // finished, or concurrently processing deliveries are skipped.
    const claim = await prisma.delivery.updateMany({
      where: {
        id: deliveryId,
        OR: [
          { status: { in: CLAIMABLE } },
          { status: "PROCESSING", updatedAt: { lt: new Date(Date.now() - staleProcessingMs) } },
        ],
      },
      data: { status: "PROCESSING" },
    });
    if (claim.count === 0) {
      const current = await prisma.delivery.findUnique({ where: { id: deliveryId }, select: { status: true } });
      log.info({ status: current?.status ?? "MISSING" }, "delivery not claimable; skipping");
      return { skipped: current?.status ?? "MISSING" };
    }

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: {
        id: true,
        workspaceId: true,
        attemptCount: true,
        event: { select: { id: true, rawBody: true, contentType: true } },
        destination: { select: { url: true, active: true, secretEncrypted: true } },
      },
    });

    const emit = (type: DeliveryEventType, status: DeliveryStatus, attemptCount: number) =>
      publish({ type, deliveryId, workspaceId: delivery.workspaceId, status, attemptCount });

    await emit("delivery.started", "PROCESSING", delivery.attemptCount);

    const attemptNumber = delivery.attemptCount + 1;
    const startedAt = new Date();
    let response: HttpResult | undefined;
    let outcome: Outcome;

    try {
      if (!delivery.destination.active) {
        outcome = { kind: "permanent", reason: "Destination is inactive" };
      } else {
        let secret: string | undefined;
        try {
          secret = decryptSecret(delivery.destination.secretEncrypted, encryptionKey);
        } catch {
          outcome = { kind: "permanent", reason: "Could not decrypt destination secret" };
        }
        if (secret !== undefined) {
          const body = Buffer.from(delivery.event.rawBody);
          const { timestamp, signature } = signWebhook(secret, body);
          response = await postWebhook({
            url: delivery.destination.url,
            body,
            timeoutMs,
            ssrf,
            headers: {
              "content-type": delivery.event.contentType ?? "application/octet-stream",
              "user-agent": "WebhookLab/1.0",
              [SIGNATURE_HEADERS.SIGNATURE]: signature,
              [SIGNATURE_HEADERS.TIMESTAMP]: String(timestamp),
              [SIGNATURE_HEADERS.EVENT]: delivery.event.id,
              [SIGNATURE_HEADERS.DELIVERY]: delivery.id,
            },
          });
          outcome = classify(response);
        }
      }
      outcome ??= { kind: "permanent", reason: "Unknown failure" };

      const completedAt = new Date();
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const status: DeliveryStatus =
        outcome.kind === "success" ? "SUCCEEDED" : outcome.kind === "retry" && !isLastAttempt ? "RETRY_SCHEDULED" : "FAILED";

      const httpResponse = response?.kind === "response" ? response : undefined;
      await prisma.$transaction([
        prisma.deliveryAttempt.create({
          data: {
            deliveryId,
            attemptNumber,
            startedAt,
            attemptedAt: startedAt,
            completedAt,
            durationMs: completedAt.getTime() - startedAt.getTime(),
            responseStatus: httpResponse?.status ?? null,
            responseHeaders: (httpResponse?.headers as Prisma.InputJsonObject | undefined) ?? undefined,
            responseBody: httpResponse?.body ?? null,
            errorMessage: outcome.kind === "success" ? null : outcome.reason,
          },
        }),
        prisma.delivery.update({
          where: { id: deliveryId },
          data: { status, attemptCount: { increment: 1 } },
        }),
      ]);

      log.info({ attemptNumber, status, responseStatus: httpResponse?.status, reason: "reason" in outcome ? outcome.reason : undefined }, "delivery attempt finished");
      await emit(EVENT_FOR_STATUS[status]!, status, attemptNumber);

      if (outcome.kind === "permanent") throw new UnrecoverableError(outcome.reason);
      if (outcome.kind === "retry") throw new Error(outcome.reason); // BullMQ applies backoff, or gives up on the last attempt
      return { status: "SUCCEEDED", attemptNumber };
    } catch (err) {
      // If bookkeeping itself failed, don't leave the delivery stuck in PROCESSING:
      // hand it back so the BullMQ retry can claim it.
      await prisma.delivery
        .updateMany({ where: { id: deliveryId, status: "PROCESSING" }, data: { status: "RETRY_SCHEDULED" } })
        .catch((resetErr: unknown) => log.error({ err: resetErr }, "failed to release delivery"));
      throw err;
    }
  };
}
