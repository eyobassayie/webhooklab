import { describe, expect, it } from "vitest";
import { prisma } from "@webhooklab/db";
import { env } from "../src/env";
import { DEMO_EMAIL, DEMO_PASSWORD, seedDemo } from "../src/seed/demo";
import { api } from "./helpers";

const opts = () => ({ encryptionKey: env.ENCRYPTION_KEY, apiUrl: env.API_URL });

async function snapshot(workspaceId: string) {
  const [endpoints, destinations, events, deliveries, attempts, statuses] = await Promise.all([
    prisma.endpoint.findMany({ where: { workspaceId }, select: { publicId: true }, orderBy: { name: "asc" } }),
    prisma.destination.findMany({ where: { workspaceId }, select: { id: true, secretEncrypted: true } }),
    prisma.incomingEvent.count({ where: { workspaceId } }),
    prisma.delivery.count({ where: { workspaceId } }),
    prisma.deliveryAttempt.count({ where: { delivery: { workspaceId } } }),
    prisma.delivery.groupBy({ by: ["status"], where: { workspaceId }, _count: true, orderBy: { status: "asc" } }),
  ]);
  return { endpoints, destinations, events, deliveries, attempts, statuses };
}

describe("demo seed", () => {
  it("is idempotent and produces a usable demo account", async () => {
    const first = await seedDemo(opts());
    expect(first.newSecret).toMatch(/^whsec_/);
    const before = await snapshot(first.workspaceId);
    expect(before.events).toBe(6);
    expect(before.endpoints).toHaveLength(3);
    // Only settled deliveries: nothing for the worker to pick up, nothing stuck forever.
    expect(before.statuses.map((s) => s.status).sort()).toEqual(["CANCELLED", "FAILED", "SUCCEEDED"]);

    const second = await seedDemo(opts());
    expect(second.workspaceId).toBe(first.workspaceId);
    expect(second.newSecret).toBeUndefined();
    expect(await snapshot(second.workspaceId)).toEqual(before);
    expect(await prisma.user.count({ where: { email: DEMO_EMAIL } })).toBe(1);
    expect(await prisma.membership.count({ where: { user: { email: DEMO_EMAIL } } })).toBe(1);

    const login = await api().post("/api/v1/auth/login").send({ email: DEMO_EMAIL, password: DEMO_PASSWORD });
    expect(login.status).toBe(200);
    const stats = await api()
      .get(`/api/v1/workspaces/${first.workspaceId}/stats`)
      .set("Authorization", `Bearer ${login.body.data.accessToken}`);
    expect(stats.body.data).toMatchObject({ incomingEvents: 6, activeEndpoints: 3, succeededDeliveries: 2, failedDeliveries: 2, pendingDeliveries: 0 });
  });
});
