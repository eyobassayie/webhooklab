import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { testDatabaseUrl } from "@webhooklab/db/testing";

export const TEST_EMAIL_DOMAIN = "test.webhooklab.dev";

/**
 * Tests run against their own database, webhooklab_test, on the server from
 * TEST_DATABASE_URL or DATABASE_URL. This keeps a running dev worker from ever
 * seeing test outbox rows, and vice versa.
 */
export function loadTestEnv() {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  process.env.DATABASE_URL = testDatabaseUrl("webhooklab_test");
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? "silent";
  // Suites make many requests from one IP; rate limiting has its own test.
  process.env.RATE_LIMIT_INGEST_PER_MIN = "100000";
  process.env.RATE_LIMIT_AUTH_PER_MIN = "100000";
  // SSRF protection is always strict under test, whatever the local .env says.
  process.env.ALLOW_PRIVATE_DESTINATIONS = "false";
}
