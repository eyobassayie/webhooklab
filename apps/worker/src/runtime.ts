import { Queue, Worker } from "bullmq";
import { Redis, type RedisOptions } from "ioredis";
import type { Logger } from "pino";
import { prisma as defaultPrisma, type PrismaClient } from "@webhooklab/db";
import type { SsrfOptions } from "@webhooklab/security";
import { DELIVERY_QUEUE_NAME, type DeliveryJobData } from "@webhooklab/shared";
import { createDeliveryProcessor } from "./delivery-processor";
import { deliveryEventPublisher } from "./events";
import { OutboxDispatcher } from "./outbox-dispatcher";
import { computeBackoff } from "./retry-policy";

export interface WorkerConfig {
  redisUrl: string;
  encryptionKey: string;
  logger: Logger;
  ssrf: SsrfOptions;
  concurrency: number;
  maxAttempts: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  timeoutMs: number;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  /** Defaults to "webhook-deliveries"; tests use their own. */
  queueName?: string;
  staleProcessingMs?: number;
  prisma?: PrismaClient;
}

function connect(url: string, logger: Logger, role: string, options: RedisOptions) {
  const redis = new Redis(url, options);
  let lastError: string | undefined;
  redis.on("error", (err) => {
    if (err.message !== lastError) logger.warn({ err, role }, "redis connection error");
    lastError = err.message;
  });
  redis.on("ready", () => {
    if (lastError) logger.info({ role }, "redis reconnected");
    lastError = undefined;
  });
  return redis;
}

/** Outbox dispatcher + BullMQ delivery worker, sharing one config. */
export function createWorkerRuntime(config: WorkerConfig) {
  const { logger } = config;
  const prisma = config.prisma ?? defaultPrisma;
  const queueName = config.queueName ?? DELIVERY_QUEUE_NAME;

  // Producer: fail fast while disconnected, so a dead Redis rolls back the
  // outbox transaction instead of silently buffering.
  const queueConnection = connect(config.redisUrl, logger, "queue", { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  // Consumer: BullMQ requires maxRetriesPerRequest: null for blocking commands.
  const workerConnection = connect(config.redisUrl, logger, "worker", { maxRetriesPerRequest: null });
  const publisherConnection = connect(config.redisUrl, logger, "publisher", { maxRetriesPerRequest: 1 });

  const publish = deliveryEventPublisher(publisherConnection, logger);
  const queue = new Queue<DeliveryJobData>(queueName, { connection: queueConnection });
  queue.on("error", (err) => logger.warn({ err }, "queue error"));

  const dispatcher = new OutboxDispatcher({
    prisma,
    queue,
    publish,
    logger: logger.child({ component: "outbox" }),
    batchSize: config.outboxBatchSize,
    pollIntervalMs: config.outboxPollIntervalMs,
    maxAttempts: config.maxAttempts,
  });

  const processor = createDeliveryProcessor({
    prisma,
    publish,
    logger: logger.child({ component: "delivery" }),
    encryptionKey: config.encryptionKey,
    timeoutMs: config.timeoutMs,
    ssrf: config.ssrf,
    staleProcessingMs: config.staleProcessingMs ?? Math.max(120_000, config.timeoutMs * 4),
  });

  const worker = new Worker<DeliveryJobData>(queueName, processor, {
    connection: workerConnection,
    concurrency: config.concurrency,
    autorun: false,
    settings: {
      backoffStrategy: (attemptsMade: number) =>
        computeBackoff(attemptsMade, { baseMs: config.retryBaseDelayMs, maxMs: config.retryMaxDelayMs }),
    },
  });
  worker.on("error", (err) => logger.warn({ err }, "worker error"));
  worker.on("failed", (job, err) =>
    logger.debug({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message }, "job attempt failed"),
  );

  return {
    queue,
    worker,
    dispatcher,
    start() {
      void worker.run();
      dispatcher.start();
    },
    /** Stops polling, lets in-flight deliveries finish, then closes connections. */
    async stop() {
      await dispatcher.stop();
      await worker.close();
      await queue.close();
      await Promise.allSettled([queueConnection, workerConnection, publisherConnection].map((c) => c.quit()));
    },
  };
}

export type WorkerRuntime = ReturnType<typeof createWorkerRuntime>;
