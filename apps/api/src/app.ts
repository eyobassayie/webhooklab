import express from "express";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";
import { prisma } from "@webhooklab/db";
import { env } from "./env";
import { logger } from "./logger";
import { redis } from "./redis";
import { resolveCorrelationId } from "./middleware/correlation-id";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { apiV1 } from "./routes";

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
  app.use(
    pinoHttp({
      logger,
      genReqId: resolveCorrelationId,
      customAttributeKeys: { reqId: "correlationId" },
      // Bind correlationId onto req.log so every handler log line carries it.
      quietReqLogger: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: env.MAX_REQUEST_SIZE }));

  // Infra probes stay unversioned so orchestrators don't depend on API versions.
  app.get("/health", (_req, res) => {
    res.json({ data: { status: "ok", uptime: process.uptime() } });
  });

  app.get("/ready", async (_req, res) => {
    const [database, redisStatus] = await Promise.all([
      check(() => prisma.$queryRaw`SELECT 1`),
      check(() => redis.ping()),
    ]);
    const checks = { database, redis: redisStatus };
    if (database === "up" && redisStatus === "up") {
      res.json({ data: { status: "ready", checks } });
    } else {
      res.status(503).json({
        error: { code: "NOT_READY", message: "One or more dependencies are unavailable", details: checks },
      });
    }
  });

  app.use("/api/v1", apiV1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
