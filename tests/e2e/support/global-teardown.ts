import { readFileSync, rmSync } from "node:fs";
import { Redis } from "ioredis";
import { truncateAll } from "@webhooklab/db/testing";
import { E2E_DATABASE_URL, E2E_REDIS_URL, WORKER_HEARTBEAT_FILE } from "./env";
import { WORKER_PID_FILE } from "./global-setup";

/** Stops the worker and leaves the e2e database and Redis empty. */
export default async function globalTeardown() {
  try {
    const pid = Number(readFileSync(WORKER_PID_FILE, "utf8"));
    process.kill(-pid, "SIGTERM");
    await new Promise((r) => setTimeout(r, 1_500));
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  } catch {
    // never started
  }
  rmSync(WORKER_PID_FILE, { force: true });
  rmSync(WORKER_HEARTBEAT_FILE, { force: true });

  await truncateAll(E2E_DATABASE_URL);
  const redis = new Redis(E2E_REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}
