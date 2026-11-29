import { writeFile } from "node:fs/promises";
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
  retention: {
    eventRetentionDays: env.EVENT_RETENTION_DAYS,
    outboxRetentionHours: env.OUTBOX_RETENTION_HOURS,
    intervalMs: env.RETENTION_INTERVAL_MS,
  },
});
runtime.start();
logger.info({ concurrency: env.WORKER_CONCURRENCY }, "worker started: outbox dispatcher + delivery worker");

// Liveness for container healthchecks (the worker has no HTTP server): the file is
// refreshed only while the BullMQ consumer runs and Postgres answers, so a stale
// mtime means the worker is wedged or cut off.
const heartbeatFile = process.env.WORKER_HEARTBEAT_FILE;
async function beat(file: string) {
  try {
    if (!runtime.worker.isRunning()) return;
    await prisma.$queryRaw`SELECT 1`;
    await writeFile(file, new Date().toISOString());
  } catch (err) {
    logger.warn({ err }, "heartbeat check failed");
  }
}
if (heartbeatFile) setTimeout(() => void beat(heartbeatFile), 500);
const heartbeat = heartbeatFile ? setInterval(() => void beat(heartbeatFile), 10_000) : undefined;

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  clearInterval(heartbeat);
  await runtime.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
