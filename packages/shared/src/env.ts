import { z } from "zod";
import { MAX_REQUEST_SIZE } from "./constants";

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

export const ApiEnvSchema = BaseEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  APP_URL: z.url(),
  API_URL: z.url(),
  MAX_REQUEST_SIZE: z.coerce.number().int().positive().default(MAX_REQUEST_SIZE),
  RATE_LIMIT_INGEST_PER_MIN: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(60),
}).refine(noPrivateDestinationsInProduction, productionMessage);
export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export const WorkerEnvSchema = BaseEnvSchema.refine(noPrivateDestinationsInProduction, productionMessage);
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
