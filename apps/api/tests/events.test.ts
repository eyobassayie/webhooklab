import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@webhooklab/db";
import {
  api,
  createEndpoint,
  expectError,
  registerUser,
  scoped,
  type CreatedEndpoint,
  type RegisteredUser,
} from "./helpers";

interface Summary {
  id: string;
  method: string;
  byteSize: number;
}

describe("Event inspector", () => {
  let a: RegisteredUser;
  let b: RegisteredUser;
  let ep: CreatedEndpoint;
  const ids: string[] = [];

  beforeAll(async () => {
    a = await registerUser("ev-a");
    b = await registerUser("ev-b");
    ep = await createEndpoint(a);

    const send = async (method: "post" | "put" | "get", body?: string, headers: Record<string, string> = {}) => {
      let req = api()[method](`/in/${ep.publicId}`).set(headers);
      if (body !== undefined) req = req.send(body);
      const res = await req.expect(202);
      ids.push(res.body.data.id);
    };

    await send("post", '{"type":"order.created","amount":10}', { "Content-Type": "application/json" });
    await send("post", '{"type":"order.paid","amount":10}', { "Content-Type": "application/json" });
    await send("put", "name=Zoë&city=Addis", { "Content-Type": "application/x-www-form-urlencoded" });
    await send("get", undefined, { "X-Trace-Tag": "needle-in-header" });
    await send("post", "<xml>hello</xml>", { "Content-Type": "text/xml" });
  });

  const list = (query = "", user = a, workspaceId?: string) =>
    api().get(`/api/v1/endpoints/${ep.id}/events${query}`).set(scoped(user, workspaceId));

  it("paginates newest first with meta", async () => {
    const page1 = await list("?limit=2&page=1");
    expect(page1.status).toBe(200);
    expect(page1.body.meta).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
    expect(page1.body.data.map((e: Summary) => e.id)).toEqual([ids[4], ids[3]]);
    expect(page1.body.data[0]).toMatchObject({
      method: "POST",
      contentType: "text/xml",
      byteSize: Buffer.byteLength("<xml>hello</xml>"),
      endpointId: ep.id,
    });
    expect(page1.body.data[0]).not.toHaveProperty("rawBody");

    const page3 = await list("?limit=2&page=3");
    expect(page3.body.data.map((e: Summary) => e.id)).toEqual([ids[0]]);

    const beyond = await list("?limit=2&page=9");
    expect(beyond.body.data).toEqual([]);
  });

  it("filters by method (case-insensitive)", async () => {
    const res = await list("?method=put");
    expect(res.body.data.map((e: Summary) => e.id)).toEqual([ids[2]]);
    expectError(await list("?method=TRACE"), 400, "VALIDATION_ERROR");
  });

  it("searches body text, headers and content type", async () => {
    const body = await list("?search=order.created");
    expect(body.body.data.map((e: Summary) => e.id)).toEqual([ids[0]]);

    const bodyCi = await list("?search=ORDER.");
    expect(bodyCi.body.meta.total).toBe(2);

    const unicode = await list(`?search=${encodeURIComponent("Zoë")}`);
    expect(unicode.body.data.map((e: Summary) => e.id)).toEqual([ids[2]]);

    const header = await list("?search=needle-in-header");
    expect(header.body.data.map((e: Summary) => e.id)).toEqual([ids[3]]);

    const type = await list("?search=text/xml");
    expect(type.body.data.map((e: Summary) => e.id)).toEqual([ids[4]]);

    // LIKE wildcards are literal.
    expect((await list("?search=%25")).body.meta.total).toBe(0);
  });

  it("filters by date range", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 3_600_000).toISOString();
    expect((await list(`?from=${future}`)).body.meta.total).toBe(0);
    expect((await list(`?to=${past}`)).body.meta.total).toBe(0);
    expect((await list(`?from=${past}&to=${future}`)).body.meta.total).toBe(5);
    expectError(await list(`?from=${future}&to=${past}`), 400, "VALIDATION_ERROR");
  });

  it("returns full event details with decoded body", async () => {
    const res = await api().get(`/api/v1/events/${ids[0]}`).set(scoped(a));
    expect(res.status).toBe(200);
    const raw = '{"type":"order.created","amount":10}';
    expect(res.body.data).toMatchObject({
      id: ids[0],
      endpointId: ep.id,
      workspaceId: a.workspace.id,
      method: "POST",
      contentType: "application/json",
      sourceIp: expect.any(String),
      receivedAt: expect.any(String),
      query: {},
      headers: expect.objectContaining({ "content-type": "application/json" }),
      body: {
        text: raw,
        base64: Buffer.from(raw).toString("base64"),
        byteSize: raw.length,
        isUtf8: true,
        json: { valid: true, value: { type: "order.created", amount: 10 } },
      },
    });
    expect(res.body.data).not.toHaveProperty("rawBody");

    const xml = await api().get(`/api/v1/events/${ids[4]}`).set(scoped(a));
    expect(xml.body.data.body.json).toEqual({ valid: false });
  });

  it("reports non-UTF-8 bodies", async () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x41]);
    const sent = await api().post(`/in/${ep.publicId}`).set("Content-Type", "application/octet-stream").send(bytes);
    const res = await api().get(`/api/v1/events/${sent.body.data.id}`).set(scoped(a));
    expect(res.body.data.body).toMatchObject({ isUtf8: false, byteSize: 3, base64: bytes.toString("base64") });
    await api().delete(`/api/v1/events/${sent.body.data.id}`).set(scoped(a)).expect(204);
  });

  it("isolates events across tenants", async () => {
    // B in B's workspace: A's endpoint and events don't exist.
    expectError(await list("", b), 404, "NOT_FOUND");
    expectError(await api().get(`/api/v1/events/${ids[0]}`).set(scoped(b)), 404, "NOT_FOUND");
    expectError(await api().delete(`/api/v1/events/${ids[0]}`).set(scoped(b)), 404, "NOT_FOUND");
    // B claiming A's workspace is rejected by membership.
    expectError(await list("", b, a.workspace.id), 404, "NOT_FOUND");
    expectError(await api().get(`/api/v1/events/${ids[0]}`).set(scoped(b, a.workspace.id)), 404, "NOT_FOUND");

    expect(await prisma.incomingEvent.count({ where: { id: ids[0] } })).toBe(1);
  });

  it("deletes an event", async () => {
    const id = ids[1];
    expect((await api().delete(`/api/v1/events/${id}`).set(scoped(a))).status).toBe(204);
    expectError(await api().get(`/api/v1/events/${id}`).set(scoped(a)), 404, "NOT_FOUND");
    expectError(await api().get("/api/v1/events/not-a-uuid").set(scoped(a)), 404, "NOT_FOUND");
  });
});
