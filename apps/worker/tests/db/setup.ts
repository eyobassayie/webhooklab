import { afterAll } from "vitest";
import { loadWorkerTestEnv } from "./global-setup";

loadWorkerTestEnv();

afterAll(async () => {
  const { prisma } = await import("@webhooklab/db");
  await prisma.$disconnect();
});
