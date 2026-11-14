import { pino } from "pino";
import { env } from "./env";

/** Paths whose values must never reach the logs. */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'req.headers["x-webhook-secret"]',
  'req.headers["x-hub-signature"]',
  'req.headers["x-hub-signature-256"]',
  'req.headers["stripe-signature"]',
  'req.headers["x-webhooklab-signature"]',
  'res.headers["set-cookie"]',
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "secret",
  "secretEncrypted",
  "*.secret",
  "*.secretEncrypted",
  "*.*.secret",
  "*.*.secretEncrypted",
  "encryptionKey",
  "*.encryptionKey",
  "*.authorization",
];

export const redactOptions = { paths: REDACT_PATHS, censor: "[REDACTED]" };

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: "api" },
  redact: redactOptions,
  timestamp: pino.stdTimeFunctions.isoTime,
});
