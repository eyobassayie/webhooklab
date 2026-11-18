import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TEST_EMAIL_DOMAIN = "test.webhooklab.dev";
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * Tests run against their own database (default: the dev DATABASE_URL with the
 * database renamed to webhooklab_test, or TEST_DATABASE_URL). This keeps a
 * running dev worker from ever seeing test outbox rows, and vice versa.
 */
function testDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  const base = explicit ?? process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL (or TEST_DATABASE_URL) must be set");
  const url = new URL(base);
  if (!explicit) url.pathname = "/webhooklab_test";
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to run tests against ${url.pathname.slice(1)}: test database names must end in _test`);
  }
  return url.toString();
}

export function loadTestEnv() {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? "silent";
  // Suites make many requests from one IP; rate limiting has its own test.
  process.env.RATE_LIMIT_INGEST_PER_MIN = "100000";
  process.env.RATE_LIMIT_AUTH_PER_MIN = "100000";
  // SSRF protection is always strict under test, whatever the local .env says.
  process.env.ALLOW_PRIVATE_DESTINATIONS = "false";
}
