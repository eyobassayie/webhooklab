import { describe, expect, it } from "vitest";
import { api, bearer, createEndpoint, expectError, registerUser, scoped } from "./helpers";

describe("/api/v1/endpoints", () => {
  it("requires the x-workspace-id header and membership", async () => {
    const a = await registerUser("ep-hdr");
    const b = await registerUser("ep-hdr-b");

    expectError(await api().get("/api/v1/endpoints").set(bearer(a.accessToken)), 400, "WORKSPACE_REQUIRED");
    expectError(await api().get("/api/v1/endpoints").set(scoped(a, b.workspace.id)), 404, "NOT_FOUND");
    expectError(await api().get("/api/v1/endpoints").set(scoped(a, "not-a-uuid")), 404, "NOT_FOUND");
    expectError(await api().get("/api/v1/endpoints").set("x-workspace-id", a.workspace.id), 401, "UNAUTHORIZED");
  });

  it("supports create, list, get, update and delete", async () => {
    const a = await registerUser("ep-crud");

    const first = await createEndpoint(a, { name: "Stripe" });
    expect(first).toMatchObject({ name: "Stripe", active: true, expiresAt: null, eventCount: 0 });
    expect(first.publicId).toMatch(/^wh_[0-9a-f]{24}$/);
    expect(first.url).toBe(`http://localhost:4000/in/${first.publicId}`);

    const second = await createEndpoint(a, { name: "GitHub", active: false });
    expect(second.active).toBe(false);

    // Newest first, with event counts.
    await api().post(`/in/${first.publicId}`).send({ hello: "world" }).expect(202);
    const list = await api().get("/api/v1/endpoints").set(scoped(a));
    expect(list.status).toBe(200);
    expect(list.body.data.map((e: { id: string }) => e.id)).toEqual([second.id, first.id]);
    expect(list.body.data[1].eventCount).toBe(1);

    const get = await api().get(`/api/v1/endpoints/${first.id}`).set(scoped(a));
    expect(get.status).toBe(200);
    expect(get.body.data).toMatchObject({ id: first.id, name: "Stripe", eventCount: 1 });

    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const patched = await api()
      .patch(`/api/v1/endpoints/${first.id}`)
      .set(scoped(a))
      .send({ name: "Stripe (prod)", active: false, expiresAt });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ name: "Stripe (prod)", active: false, expiresAt });

    const cleared = await api().patch(`/api/v1/endpoints/${first.id}`).set(scoped(a)).send({ expiresAt: null });
    expect(cleared.body.data.expiresAt).toBeNull();

    expectError(
      await api().patch(`/api/v1/endpoints/${first.id}`).set(scoped(a)).send({}),
      400,
      "VALIDATION_ERROR",
    );
    expectError(
      await api().post("/api/v1/endpoints").set(scoped(a)).send({ name: "x", expiresAt: "2000-01-01" }),
      400,
      "VALIDATION_ERROR",
    );

    const del = await api().delete(`/api/v1/endpoints/${first.id}`).set(scoped(a));
    expect(del.status).toBe(204);
    expectError(await api().get(`/api/v1/endpoints/${first.id}`).set(scoped(a)), 404, "NOT_FOUND");
    expectError(await api().post(`/in/${first.publicId}`).send("x"), 404, "ENDPOINT_NOT_FOUND");
  });

  it("rotate-token issues a new publicId and the old URL stops working", async () => {
    const a = await registerUser("ep-rotate");
    const ep = await createEndpoint(a);
    await api().post(`/in/${ep.publicId}`).send("before").expect(202);

    const rotated = await api().post(`/api/v1/endpoints/${ep.id}/rotate-token`).set(scoped(a));
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.id).toBe(ep.id);
    expect(rotated.body.data.publicId).toMatch(/^wh_[0-9a-f]{24}$/);
    expect(rotated.body.data.publicId).not.toBe(ep.publicId);

    expectError(await api().post(`/in/${ep.publicId}`).send("after"), 404, "ENDPOINT_NOT_FOUND");
    await api().post(`/in/${rotated.body.data.publicId}`).send("after").expect(202);
  });

  it("isolates endpoints across tenants", async () => {
    const a = await registerUser("ep-tenant-a");
    const b = await registerUser("ep-tenant-b");
    const ep = await createEndpoint(a, { name: "A's secret endpoint" });

    // B, in B's own workspace, cannot see or touch A's endpoint.
    const asB = scoped(b);
    expectError(await api().get(`/api/v1/endpoints/${ep.id}`).set(asB), 404, "NOT_FOUND");
    expectError(await api().patch(`/api/v1/endpoints/${ep.id}`).set(asB).send({ name: "pwned" }), 404, "NOT_FOUND");
    expectError(await api().delete(`/api/v1/endpoints/${ep.id}`).set(asB), 404, "NOT_FOUND");
    expectError(await api().post(`/api/v1/endpoints/${ep.id}/rotate-token`).set(asB), 404, "NOT_FOUND");
    const list = await api().get("/api/v1/endpoints").set(asB);
    expect(list.body.data).toEqual([]);

    // B cannot claim A's workspace via the header.
    expectError(await api().get(`/api/v1/endpoints/${ep.id}`).set(scoped(b, a.workspace.id)), 404, "NOT_FOUND");

    // A's endpoint is untouched.
    const own = await api().get(`/api/v1/endpoints/${ep.id}`).set(scoped(a));
    expect(own.body.data).toMatchObject({ name: "A's secret endpoint", publicId: ep.publicId });
  });
});
