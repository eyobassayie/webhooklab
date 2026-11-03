import express from "express";
import { pinoHttp } from "pino-http";
import { prisma } from "@webhooklab/db";
import { env } from "./env";
import { logger } from "./logger";
import { redis } from "./redis";

const CHECK_TIMEOUT_MS = 2_000;

async function check(fn: () => Promise<unknown>): Promise<"up" | "down"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), CHECK_TIMEOUT_MS);
      }),
    ]);
    return "up";
  } catch (err) {
    logger.warn({ err }, "readiness check failed");
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(pinoHttp({ logger }));
  app.use(express.json({ limit: env.MAX_REQUEST_SIZE }));

  // Liveness: the process is up and serving requests.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", uptime: process.uptime() });
  });

  // Readiness: dependencies are reachable.
  app.get("/ready", async (_req, res) => {
    const [database, redisStatus] = await Promise.all([
      check(() => prisma.$queryRaw`SELECT 1`),
      check(() => redis.ping()),
    ]);
    const ready = database === "up" && redisStatus === "up";
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not_ready",
      checks: { database, redis: redisStatus },
    });
  });

  return app;
}
