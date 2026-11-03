import { Redis } from "ioredis";
import { env } from "./env";
import { logger } from "./logger";

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
});

let lastError: string | undefined;
redis.on("error", (err) => {
  // Avoid flooding the log while ioredis retries the connection.
  if (err.message !== lastError) logger.warn({ err }, "redis connection error");
  lastError = err.message;
});
redis.on("ready", () => {
  lastError = undefined;
  logger.info("redis connected");
});
