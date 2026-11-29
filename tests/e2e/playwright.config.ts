import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { API_URL, REPO_ROOT, WEB_PORT, WEB_URL, serverEnv } from "./support/env";

/**
 * Real-browser tests against the API, worker and production web build, using a
 * dedicated database (webhooklab_e2e_test) and Redis DB that are emptied before
 * and after the run.
 *
 * Browser: PLAYWRIGHT_CHROMIUM_PATH, else a system Chromium at /usr/bin/chromium,
 * else Playwright's own (`pnpm --filter @webhooklab/e2e exec playwright install chromium`).
 */
const systemChromium = ["/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? systemChromium;

export default defineConfig({
  testDir: "./specs",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./support/global-setup.ts",
  globalTeardown: "./support/global-teardown.ts",
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, launchOptions: { executablePath } },
    },
  ],
  webServer: [
    {
      command: "pnpm --filter @webhooklab/api start",
      cwd: REPO_ROOT,
      // /health, not /ready: webServer starts before globalSetup creates the database.
      url: `${API_URL}/health`,
      env: serverEnv,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: `pnpm --filter @webhooklab/web build && pnpm --filter @webhooklab/web exec vite preview --port ${WEB_PORT} --strictPort`,
      cwd: REPO_ROOT,
      url: WEB_URL,
      // A real production bundle, whatever NODE_ENV the API runs with.
      env: { ...serverEnv, NODE_ENV: "production" },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
