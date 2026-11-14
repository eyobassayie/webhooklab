import { prisma } from "@webhooklab/db";
import { env } from "./env";
import { logger } from "./logger";
import { redis } from "./redis";
import { createServer } from "./server";

if (env.ALLOW_PRIVATE_DESTINATIONS) {
  logger.warn("ALLOW_PRIVATE_DESTINATIONS is enabled: destinations may target private/loopback addresses");
}

const { httpServer, io } = createServer();

httpServer.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, `API listening on ${env.API_URL}`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  await new Promise<void>((resolve) => io.close(() => resolve())); // also closes httpServer
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
