import { describe, expect, it } from "vitest";
import { api, bearer, expectError, registerUser } from "./helpers";

describe("/api/v1/workspaces", () => {
  it("requires authentication", async () => {
    expectError(await api().get("/api/v1/workspaces"), 401, "UNAUTHORIZED");
  });

  it("lists the caller's workspaces", async () => {
    const a = await registerUser("ws-list", "List Space");
    const res = await api().get("/api/v1/workspaces").set(bearer(a.accessToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      expect.objectContaining({ id: a.workspace.id, name: "List Space", role: "OWNER" }),
    ]);
  });

  it("creates a workspace with an OWNER membership", async () => {
    const a = await registerUser("ws-create");
    const created = await api()
      .post("/api/v1/workspaces")
      .set(bearer(a.accessToken))
      .send({ name: "  Second Space  " });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: "Second Space", role: "OWNER" });

    const list = await api().get("/api/v1/workspaces").set(bearer(a.accessToken));
    expect(list.body.data.map((w: { id: string }) => w.id)).toEqual([
      a.workspace.id,
      created.body.data.id,
    ]);

    const get = await api().get(`/api/v1/workspaces/${created.body.data.id}`).set(bearer(a.accessToken));
    expect(get.status).toBe(200);
    expect(get.body.data).toMatchObject({ id: created.body.data.id, role: "OWNER" });
  });

  it("validates the create body", async () => {
    const a = await registerUser("ws-invalid");
    const res = await api().post("/api/v1/workspaces").set(bearer(a.accessToken)).send({ name: "" });
    expectError(res, 400, "VALIDATION_ERROR");
  });

  describe("tenant isolation", () => {
    it("rejects user A reading user B's workspace", async () => {
      const a = await registerUser("tenant-a");
      const b = await registerUser("tenant-b");

      const res = await api().get(`/api/v1/workspaces/${b.workspace.id}`).set(bearer(a.accessToken));
      expectError(res, 404, "NOT_FOUND");
      expect(JSON.stringify(res.body)).not.toContain(b.workspace.name);

      // Same response as for an ID that doesn't exist, so existence isn't leaked.
      const missing = await api()
        .get("/api/v1/workspaces/00000000-0000-4000-8000-000000000000")
        .set(bearer(a.accessToken));
      expect(missing.status).toBe(res.status);
      expect(missing.body).toEqual(res.body);

      const list = await api().get("/api/v1/workspaces").set(bearer(a.accessToken));
      expect(list.body.data.map((w: { id: string }) => w.id)).not.toContain(b.workspace.id);

      // B still has access.
      const own = await api().get(`/api/v1/workspaces/${b.workspace.id}`).set(bearer(b.accessToken));
      expect(own.status).toBe(200);
    });

    it("returns 404 for a malformed workspace id", async () => {
      const a = await registerUser("tenant-bad-id");
      const res = await api().get("/api/v1/workspaces/not-a-uuid").set(bearer(a.accessToken));
      expectError(res, 404, "NOT_FOUND");
    });
  });
});

describe("GET /api/v1/workspaces/:id/stats", () => {
  it("counts events, active endpoints/destinations and deliveries by status", async () => {
    const { prisma } = await import("@webhooklab/db");
    const a = await registerUser("stats");
    const ws = a.workspace.id;

    const endpoint = await prisma.endpoint.create({ data: { workspaceId: ws, publicId: `wh_stats${Date.now()}a`, name: "live" } });
    await prisma.endpoint.create({ data: { workspaceId: ws, publicId: `wh_stats${Date.now()}b`, name: "paused", active: false } });
    await prisma.endpoint.create({
      data: { workspaceId: ws, publicId: `wh_stats${Date.now()}c`, name: "expired", expiresAt: new Date(Date.now() - 1000) },
    });
    const destination = await prisma.destination.create({
      data: { workspaceId: ws, name: "d", url: "https://93.184.215.14/", secretEncrypted: "x:y:z" },
    });
    await prisma.destination.create({
      data: { workspaceId: ws, name: "off", url: "https://93.184.215.14/", secretEncrypted: "x:y:z", active: false },
    });
    const event = await prisma.incomingEvent.create({
      data: { endpointId: endpoint.id, workspaceId: ws, method: "POST", headers: {}, query: {}, rawBody: new Uint8Array(0) },
    });
    await prisma.incomingEvent.create({
      data: { endpointId: endpoint.id, workspaceId: ws, method: "GET", headers: {}, query: {}, rawBody: new Uint8Array(0) },
    });
    const statuses = ["SUCCEEDED", "SUCCEEDED", "FAILED", "PENDING", "QUEUED", "PROCESSING", "RETRY_SCHEDULED", "CANCELLED"] as const;
    for (const [i, status] of statuses.entries()) {
      await prisma.delivery.create({
        data: { eventId: event.id, destinationId: destination.id, workspaceId: ws, status, idempotencyKey: `stats:${ws}:${i}` },
      });
    }

    const res = await api().get(`/api/v1/workspaces/${ws}/stats`).set(bearer(a.accessToken));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: {
        incomingEvents: 2,
        activeEndpoints: 1,
        activeDestinations: 1,
        succeededDeliveries: 2,
        failedDeliveries: 1,
        pendingDeliveries: 4,
      },
    });
  });

  it("returns zeros for an empty workspace and 404 for non-members", async () => {
    const a = await registerUser("stats-empty");
    const b = await registerUser("stats-other");
    const own = await api().get(`/api/v1/workspaces/${a.workspace.id}/stats`).set(bearer(a.accessToken));
    expect(own.body.data).toEqual({
      incomingEvents: 0,
      activeEndpoints: 0,
      activeDestinations: 0,
      succeededDeliveries: 0,
      failedDeliveries: 0,
      pendingDeliveries: 0,
    });
    expectError(await api().get(`/api/v1/workspaces/${a.workspace.id}/stats`).set(bearer(b.accessToken)), 404, "NOT_FOUND");
  });
});
