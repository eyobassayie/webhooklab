import { spawn } from "node:child_process";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { Redis } from "ioredis";
import { prepareTestDatabase } from "@webhooklab/db/testing";
import { E2E_DATABASE_URL, E2E_REDIS_URL, REPO_ROOT, WORKER_HEARTBEAT_FILE, serverEnv } from "./env";

export const WORKER_PID_FILE = `${REPO_ROOT}tests/e2e/.worker-pid`;

/**
 * Fresh database and Redis, then the delivery worker. (Playwright's webServer
 * only manages processes with a port or URL to wait on; the API and web servers
 * are started there.)
 */
export default async function globalSetup() {
  await prepareTestDatabase(E2E_DATABASE_URL);
  const redis = new Redis(E2E_REDIS_URL);
  await redis.flushdb();
  await redis.quit();

  rmSync(WORKER_HEARTBEAT_FILE, { force: true });
  const worker = spawn("pnpm", ["--filter", "@webhooklab/worker", "start"], {
    cwd: REPO_ROOT,
    env: serverEnv,
    stdio: ["ignore", "inherit", "inherit"],
    detached: true, // own process group, so teardown stops pnpm, tsx and node together
  });
  worker.unref();
  writeFileSync(WORKER_PID_FILE, String(worker.pid));

  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      statSync(WORKER_HEARTBEAT_FILE);
      return;
    } catch {
      if (worker.exitCode !== null) throw new Error(`worker exited with code ${worker.exitCode}`);
      if (Date.now() > deadline) throw new Error("worker did not become healthy within 60s");
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
