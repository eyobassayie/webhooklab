import { afterAll } from "vitest";
import { loadTestEnv } from "./load-env";

loadTestEnv();

afterAll(async () => {
  const [{ prisma }, { redis }] = await Promise.all([
    import("@webhooklab/db"),
    import("../src/redis"),
  ]);
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
});
