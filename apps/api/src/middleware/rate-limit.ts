import type { Request, RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { AppError } from "../lib/errors";
import { redis } from "../redis";

export interface RateLimitOptions {
  /** Max requests per window. */
  limit: number;
  windowMs?: number;
  /** Redis key prefix; distinct per limiter. */
  prefix: string;
  key?: (req: Request) => string;
}

/**
 * Redis-backed limiter, so limits hold across API instances. Fails open if
 * Redis is unavailable rather than taking the API down with it.
 */
export function createRateLimiter({ limit, windowMs = 60_000, prefix, key }: RateLimitOptions): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    passOnStoreError: true,
    keyGenerator: key,
    store: new RedisStore({
      prefix,
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<RedisReply>,
    }),
    handler: (_req, _res, next) => {
      next(new AppError(429, "RATE_LIMITED", "Too many requests, please try again later"));
    },
  });
}
