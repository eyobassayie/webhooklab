import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TEST_EMAIL_DOMAIN = "test.webhooklab.dev";

export function loadTestEnv() {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? "silent";
  // Suites make many requests from one IP; rate limiting has its own test.
  process.env.RATE_LIMIT_INGEST_PER_MIN = "100000";
  process.env.RATE_LIMIT_AUTH_PER_MIN = "100000";
  // SSRF protection is always strict under test, whatever the local .env says.
  process.env.ALLOW_PRIVATE_DESTINATIONS = "false";
}
