import { prisma } from "@webhooklab/db";
import { env } from "./env";
import { logger } from "./logger";
import { redis } from "./redis";
import { createApp } from "./app";

const server = createApp().listen(env.PORT, () => {
  logger.info({ port: env.PORT }, `API listening on ${env.API_URL}`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  server.close();
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
