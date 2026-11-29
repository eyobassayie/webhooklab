import { describe, expect, it } from "vitest";
import { prisma } from "@webhooklab/db";
import { MAX_REQUEST_SIZE } from "@webhooklab/shared";
import request from "supertest";
import { createApp } from "../src/app";
import { api, createEndpoint, expectError, registerUser } from "./helpers";

const storedEvent = (id: string) => prisma.incomingEvent.findUniqueOrThrow({ where: { id } });

describe("ALL /in/:publicId", () => {
  it("stores whitespace-sensitive JSON byte-for-byte and returns 202", async () => {
    const a = await registerUser("in-json");
    const ep = await createEndpoint(a);
    const body = '{\n  "type" :  "order.created",\t"items":[ 1 ,2 ]  }\r\n';

    const res = await api()
      .post(`/in/${ep.publicId}?source=test&tag=a&tag=b`)
      .set("Content-Type", "application/json")
      .set("X-Custom-Header", "abc")
      .send(body);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { id: expect.any(String), status: "received" } });

    const event = await storedEvent(res.body.data.id);
    expect(Buffer.from(event.rawBody).equals(Buffer.from(body, "utf8"))).toBe(true);
    expect(event).toMatchObject({
      endpointId: ep.id,
      workspaceId: a.workspace.id,
      method: "POST",
      contentType: "application/json",
      query: { source: "test", tag: ["a", "b"] },
    });
    expect(event.headers).toMatchObject({ "x-custom-header": "abc" });
    expect(event.sourceIp).toEqual(expect.any(String));
  });

  it("stores arbitrary binary bodies unchanged", async () => {
    const a = await registerUser("in-bin");
    const ep = await createEndpoint(a);
    const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x7b, 0x0a, 0x80, 0xc3]);

    const res = await api()
      .put(`/in/${ep.publicId}`)
      .set("Content-Type", "application/octet-stream")
      .send(bytes);
    expect(res.status).toBe(202);
    const event = await storedEvent(res.body.data.id);
    expect(Buffer.from(event.rawBody).equals(bytes)).toBe(true);
    expect(event.method).toBe("PUT");
  });

  it("captures a body sent without a Content-Type header", async () => {
    const a = await registerUser("in-notype");
    const ep = await createEndpoint(a);
    const res = await api().patch(`/in/${ep.publicId}`).serialize((x: unknown) => x as string).send("raw text");
    expect(res.status).toBe(202);
    const event = await storedEvent(res.body.data.id);
    expect(Buffer.from(event.rawBody).toString()).toBe("raw text");
  });

  it("supports GET with query params and an empty body", async () => {
    const a = await registerUser("in-get");
    const ep = await createEndpoint(a);
    const res = await api().get(`/in/${ep.publicId}?challenge=xyz`);
    expect(res.status).toBe(202);
    const event = await storedEvent(res.body.data.id);
    expect(event.method).toBe("GET");
    expect(event.query).toEqual({ challenge: "xyz" });
    expect(event.rawBody.byteLength).toBe(0);
    expect(event.contentType).toBeNull();
  });

  it("supports DELETE and rejects other methods with 405", async () => {
    const a = await registerUser("in-methods");
    const ep = await createEndpoint(a);
    expect((await api().delete(`/in/${ep.publicId}`)).status).toBe(202);

    const res = await api().options(`/in/${ep.publicId}`);
    expectError(res, 405, "METHOD_NOT_ALLOWED");
    expect(res.headers.allow).toBe("GET, POST, PUT, PATCH, DELETE");
  });

  it("accepts exactly MAX_REQUEST_SIZE and rejects one byte more with 413", async () => {
    const a = await registerUser("in-size");
    const ep = await createEndpoint(a);
    const type = "application/octet-stream";

    const atLimit = await api().post(`/in/${ep.publicId}`).set("Content-Type", type).send(Buffer.alloc(MAX_REQUEST_SIZE, 1));
    expect(atLimit.status).toBe(202);

    const over = await api().post(`/in/${ep.publicId}`).set("Content-Type", type).send(Buffer.alloc(MAX_REQUEST_SIZE + 1, 1));
    expectError(over, 413, "PAYLOAD_TOO_LARGE");
    expect(await prisma.incomingEvent.count({ where: { endpointId: ep.id } })).toBe(1);
  });

  it("rejects unknown, inactive and expired endpoints without storing anything", async () => {
    const a = await registerUser("in-reject");

    expectError(await api().post("/in/wh_000000000000000000000000").send("x"), 404, "ENDPOINT_NOT_FOUND");

    const inactive = await createEndpoint(a, { active: false });
    expectError(await api().post(`/in/${inactive.publicId}`).send("x"), 403, "ENDPOINT_INACTIVE");

    const expiring = await createEndpoint(a);
    await prisma.endpoint.update({ where: { id: expiring.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expectError(await api().post(`/in/${expiring.publicId}`).send("x"), 410, "ENDPOINT_EXPIRED");

    const stored = await prisma.incomingEvent.count({ where: { endpointId: { in: [inactive.id, expiring.id] } } });
    expect(stored).toBe(0);
  });

  it("never stores WebhookLab session cookies, but keeps other cookies", async () => {
    const a = await registerUser("in-cookies");
    const endpoint = await createEndpoint(a);
    const publicId = endpoint.publicId;

    const res = await api()
      .post(`/in/${publicId}`)
      .set("Cookie", "theme=dark; access_token=secret.jwt.value; refresh_token=opaque; sid=abc")
      .send("x");
    expect(res.status).toBe(202);
    const only = await api()
      .post(`/in/${publicId}`)
      .set("Cookie", "access_token=secret.jwt.value")
      .send("y");
    expect(only.status).toBe(202);

    const stored = await prisma.incomingEvent.findMany({ where: { endpointId: endpoint.id }, orderBy: { receivedAt: "asc" } });
    const [mixed, sessionOnly] = stored.map((e) => e.headers as Record<string, unknown>);
    expect(mixed?.cookie).toBe("theme=dark; sid=abc");
    expect(JSON.stringify(stored.map((e) => e.headers))).not.toContain("secret.jwt.value");
    expect(sessionOnly).not.toHaveProperty("cookie");
  });

  it("records the socket address and ignores X-Forwarded-For unless a proxy is trusted", async () => {
    const a = await registerUser("in-proxy");
    const ep = await createEndpoint(a);
    const direct = await api().post(`/in/${ep.publicId}`).set("X-Forwarded-For", "198.51.100.7").send("x");
    expect((await storedEvent(direct.body.data.id)).sourceIp).not.toBe("198.51.100.7");

    // Behind exactly one proxy (TRUST_PROXY=1), the proxy-appended client address is used,
    // and anything a client prepended itself is still ignored.
    const proxied = await request(createApp({ trustProxy: 1 }))
      .post(`/in/${ep.publicId}`)
      .set("X-Forwarded-For", "6.6.6.6, 198.51.100.7")
      .send("x");
    expect((await storedEvent(proxied.body.data.id)).sourceIp).toBe("198.51.100.7");
  });

  it("does not apply CORS headers to ingestion", async () => {
    const a = await registerUser("in-cors");
    const ep = await createEndpoint(a);
    const res = await api().post(`/in/${ep.publicId}`).set("Origin", "http://localhost:5173").send("x");
    expect(res.status).toBe(202);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
