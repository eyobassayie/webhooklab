import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { testDatabaseUrl } from "@webhooklab/db/testing";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const rootEnv = `${REPO_ROOT}.env`;
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** Ports that don't collide with `pnpm dev` (4000 / 5173). */
export const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5180);
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

/** A dedicated Redis logical database, flushed before and after the run. */
export const E2E_REDIS_DB = Number(process.env.E2E_REDIS_DB ?? 13);
function e2eRedisUrl() {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6380");
  url.pathname = `/${E2E_REDIS_DB}`;
  return url.toString();
}

export const E2E_DATABASE_URL = testDatabaseUrl("webhooklab_e2e_test");
export const E2E_REDIS_URL = e2eRedisUrl();
export const WORKER_HEARTBEAT_FILE = `${REPO_ROOT}tests/e2e/.worker-heartbeat`;

/** Environment for the API, worker and web servers under test. */
export const serverEnv: Record<string, string> = {
  ...(process.env as Record<string, string>),
  NODE_ENV: "test",
  LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? "warn",
  DATABASE_URL: E2E_DATABASE_URL,
  REDIS_URL: E2E_REDIS_URL,
  PORT: String(API_PORT),
  API_URL,
  APP_URL: WEB_URL,
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? "e2e-access-secret-0123456789abcdef0123456789",
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET ?? "e2e-refresh-secret-0123456789abcdef012345678",
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? "ab".repeat(32),
  // The receiver the tests deliver to listens on 127.0.0.1 (metadata ranges stay blocked).
  ALLOW_PRIVATE_DESTINATIONS: "true",
  RATE_LIMIT_INGEST_PER_MIN: "100000",
  RATE_LIMIT_AUTH_PER_MIN: "100000",
  TRUST_PROXY: "false",
  OUTBOX_POLL_INTERVAL_MS: "200",
  RETRY_BASE_DELAY_MS: "200",
  RETRY_MAX_DELAY_MS: "1000",
  WORKER_HEARTBEAT_FILE,
};
