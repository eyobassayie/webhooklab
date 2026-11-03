import { pino } from "pino";
import { prisma } from "@webhooklab/db";
import { WorkerEnvSchema, loadEnv } from "@webhooklab/shared";

const env = loadEnv(WorkerEnvSchema);

const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: "worker" },
  timestamp: pino.stdTimeFunctions.isoTime,
});

await prisma.$queryRaw`SELECT 1`;
logger.info("worker started (no jobs registered yet)");

// Keep the process alive until queue consumers are added.
const keepAlive = setInterval(() => {}, 1 << 30);

async function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  clearInterval(keepAlive);
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
