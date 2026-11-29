import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { prepareTestDatabase, testDatabaseUrl } from "@webhooklab/db/testing";

/** Worker DB tests use their own database, so they can run alongside the API suite. */
export function loadWorkerTestEnv() {
  const rootEnv = fileURLToPath(new URL("../../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  process.env.DATABASE_URL = testDatabaseUrl("webhooklab_worker_test");
  process.env.NODE_ENV = "test";
}

export default async function setup() {
  loadWorkerTestEnv();
  await prepareTestDatabase(process.env.DATABASE_URL!);
}
