import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TEST_EMAIL_DOMAIN = "test.webhooklab.dev";

export function loadTestEnv() {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? "silent";
}
