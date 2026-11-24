import { pino } from "pino";
import { prisma } from "@webhooklab/db";
import { WorkerEnvSchema, loadEnv } from "@webhooklab/shared/env";
import { createWorkerRuntime } from "./runtime";

const env = loadEnv(WorkerEnvSchema);

const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: "worker" },
  redact: { paths: ["secret", "*.secret", "secretEncrypted", "*.secretEncrypted"], censor: "[REDACTED]" },
  timestamp: pino.stdTimeFunctions.isoTime,
});

if (env.ALLOW_PRIVATE_DESTINATIONS) {
  logger.warn("ALLOW_PRIVATE_DESTINATIONS is enabled: deliveries may target private/loopback addresses");
}

await prisma.$queryRaw`SELECT 1`;

const runtime = createWorkerRuntime({
  redisUrl: env.REDIS_URL,
  encryptionKey: env.ENCRYPTION_KEY,
  logger,
  ssrf: { allowPrivate: env.ALLOW_PRIVATE_DESTINATIONS },
  concurrency: env.WORKER_CONCURRENCY,
  maxAttempts: env.DELIVERY_MAX_ATTEMPTS,
  retryBaseDelayMs: env.RETRY_BASE_DELAY_MS,
  retryMaxDelayMs: env.RETRY_MAX_DELAY_MS,
  timeoutMs: env.DELIVERY_TIMEOUT_MS,
  outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
  outboxBatchSize: env.OUTBOX_BATCH_SIZE,
});
runtime.start();
logger.info({ concurrency: env.WORKER_CONCURRENCY }, "worker started: outbox dispatcher + delivery worker");

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  await runtime.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
