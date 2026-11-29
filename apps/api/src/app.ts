import express, { type Request } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";
import { prisma } from "@webhooklab/db";
import { env } from "./env";
import { logger } from "./logger";
import { redis } from "./redis";
import { noopRealtime, type Realtime } from "./realtime";
import { resolveCorrelationId } from "./middleware/correlation-id";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { createRateLimiter } from "./middleware/rate-limit";
import { apiV1 } from "./routes";
import { ingestRouter, publicIdOf } from "./routes/ingest.routes";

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

export interface AppOptions {
  realtime?: Realtime;
  rateLimit?: {
    ingestPerMinute?: number;
    authPerMinute?: number;
    /** Redis key namespace; lets tests use isolated counters. */
    prefix?: string;
  };
  /** Overrides TRUST_PROXY (tests). */
  trustProxy?: boolean | number | string;
}

export function createApp({ realtime = noopRealtime, rateLimit = {}, trustProxy = env.TRUST_PROXY }: AppOptions = {}) {
  const prefix = rateLimit.prefix ?? "rl";
  // Ingestion is limited per endpoint: many unrelated senders can share an IP.
  const ingestLimiter = createRateLimiter({
    limit: rateLimit.ingestPerMinute ?? env.RATE_LIMIT_INGEST_PER_MIN,
    prefix: `${prefix}:ingest:`,
    key: (req: Request) => publicIdOf(req),
  });
  const authLimiter = createRateLimiter({
    limit: rateLimit.authPerMinute ?? env.RATE_LIMIT_AUTH_PER_MIN,
    prefix: `${prefix}:auth:`,
  });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);
  app.use(
    pinoHttp({
      logger,
      genReqId: resolveCorrelationId,
      customAttributeKeys: { reqId: "correlationId" },
      // Bind correlationId onto req.log so every handler log line carries it.
      quietReqLogger: true,
    }),
  );

  // Public ingestion first: no CORS, cookies or JSON parsing touch its body.
  app.use(ingestRouter(realtime, ingestLimiter));

  app.use(cors({ origin: [env.APP_URL], credentials: true }));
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

  app.use("/api/v1", apiV1(authLimiter, realtime));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
