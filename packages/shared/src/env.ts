import { z } from "zod";
import {
  DELIVERY_TIMEOUT_MS,
  MAX_DELIVERY_ATTEMPTS,
  MAX_REQUEST_SIZE,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
} from "./constants";

const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex chars (32 bytes)"),
  /**
   * Local-demo override that lets destinations point at private/loopback
   * addresses. Strictly false unless set to "true"; refused in production.
   */
  ALLOW_PRIVATE_DESTINATIONS: z.stringbool().default(false),
});

const noPrivateDestinationsInProduction = (env: { NODE_ENV: string; ALLOW_PRIVATE_DESTINATIONS: boolean }) =>
  !(env.NODE_ENV === "production" && env.ALLOW_PRIVATE_DESTINATIONS);
const productionMessage = {
  message: "ALLOW_PRIVATE_DESTINATIONS must not be enabled in production",
  path: ["ALLOW_PRIVATE_DESTINATIONS"],
};

/**
 * Express "trust proxy": "false" (default, the API faces clients directly), a hop
 * count such as "1" (behind one reverse proxy, e.g. the bundled Nginx), or a
 * comma-separated list of trusted proxy addresses/subnets. Decides which client
 * IP rate limits and captured events see; never trust more hops than exist, or
 * clients can spoof X-Forwarded-For.
 */
const TrustProxy = z
  .string()
  .trim()
  .default("false")
  .transform((v): boolean | number | string => {
    if (v === "" || v === "false") return false;
    if (v === "true") return true;
    if (/^\d+$/.test(v)) return Number(v);
    return v;
  });

export const ApiEnvSchema = BaseEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  APP_URL: z.url(),
  API_URL: z.url(),
  MAX_REQUEST_SIZE: z.coerce.number().int().positive().default(MAX_REQUEST_SIZE),
  RATE_LIMIT_INGEST_PER_MIN: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(60),
  TRUST_PROXY: TrustProxy,
}).refine(noPrivateDestinationsInProduction, productionMessage);
export type ApiEnv = z.infer<typeof ApiEnvSchema>;

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

export const WorkerEnvSchema = BaseEnvSchema.extend({
  WORKER_CONCURRENCY: positiveInt(5),
  DELIVERY_MAX_ATTEMPTS: positiveInt(MAX_DELIVERY_ATTEMPTS),
  DELIVERY_TIMEOUT_MS: positiveInt(DELIVERY_TIMEOUT_MS),
  RETRY_BASE_DELAY_MS: positiveInt(RETRY_BASE_DELAY_MS),
  RETRY_MAX_DELAY_MS: positiveInt(RETRY_MAX_DELAY_MS),
  OUTBOX_POLL_INTERVAL_MS: positiveInt(1_000),
  OUTBOX_BATCH_SIZE: positiveInt(100),
  /** Captured events (and their deliveries/attempts) older than this are deleted. */
  EVENT_RETENTION_DAYS: positiveInt(7),
  /** Published outbox rows are only an audit trail; they're pruned after this. */
  OUTBOX_RETENTION_HOURS: positiveInt(24),
  /** How often the retention job runs. */
  RETENTION_INTERVAL_MS: positiveInt(60 * 60 * 1000),
}).refine(noPrivateDestinationsInProduction, productionMessage);
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

/** Parse env or exit the process with a readable list of problems. */
export function loadEnv<T extends z.ZodType>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    console.error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
    process.exit(1);
  }
  return result.data;
}
