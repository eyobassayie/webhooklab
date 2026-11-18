import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Resolver } from "@webhooklab/security";
import { postWebhook } from "../src/http-client";

type Handler = (req: IncomingMessage, body: Buffer, res: ServerResponse) => void;

let server: Server;
let port: number;
const handlers = new Map<string, Handler>();
const hits: { path: string; headers: IncomingMessage["headers"]; body: Buffer }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      hits.push({ path: req.url ?? "", headers: req.headers, body });
      (handlers.get(req.url ?? "") ?? ((_r, _b, r) => r.end("ok")))(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

// The receiver is on loopback, so tests opt into private addresses explicitly and
// reach it through a fake DNS name, which exercises the pinned lookup.
const resolver: Resolver = async (host) => {
  if (host === "receiver.test") return [{ address: "127.0.0.1", family: 4 }];
  throw new Error("ENOTFOUND");
};
const LOCAL = { allowPrivate: true, resolver };
const url = (path: string) => `http://receiver.test:${port}${path}`;

const post = (path: string, extra: Partial<Parameters<typeof postWebhook>[0]> = {}) =>
  postWebhook({ url: url(path), body: Buffer.from("payload"), headers: { "x-test": "1" }, timeoutMs: 2_000, ssrf: LOCAL, ...extra });

describe("postWebhook", () => {
  it("POSTs the exact body bytes through the pinned address", async () => {
    const body = Buffer.from([0x7b, 0x20, 0x0a, 0x00, 0xff, 0x7d]);
    const result = await post("/ok", { body, headers: { "content-type": "application/json", "x-test": "1" } });
    expect(result).toMatchObject({ kind: "response", status: 200 });
    const hit = hits.find((h) => h.path === "/ok")!;
    expect(hit.body.equals(body)).toBe(true);
    expect(hit.headers["x-test"]).toBe("1");
    expect(hit.headers["content-length"]).toBe(String(body.length));
    expect(hit.headers.host).toBe(`receiver.test:${port}`);
  });

  it("stores only allow-listed response headers and truncates the body to 2048 chars", async () => {
    handlers.set("/big", (_req, _body, res) => {
      res.setHeader("content-type", "text/plain");
      res.setHeader("set-cookie", "session=secret");
      res.setHeader("x-request-id", "req-1");
      res.end("x".repeat(100_000));
    });
    const result = await post("/big");
    expect(result.kind).toBe("response");
    if (result.kind !== "response") return;
    expect(result.body).toHaveLength(2048);
    expect(result.headers).toEqual({
      "content-type": "text/plain",
      "x-request-id": "req-1",
      "content-length": expect.any(String),
      date: expect.any(String),
    });
  });

  it("does not follow redirects, even to internal addresses", async () => {
    handlers.set("/redirect", (_req, _body, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/internal` });
      res.end();
    });
    const result = await post("/redirect");
    expect(result).toMatchObject({ kind: "response", status: 302, headers: { location: `http://127.0.0.1:${port}/internal` } });
    expect(hits.some((h) => h.path === "/internal")).toBe(false);
  });

  it("times out slow destinations", async () => {
    handlers.set("/slow", (_req, _body, res) => {
      setTimeout(() => res.end("late"), 1_000);
    });
    const started = Date.now();
    const result = await post("/slow", { timeoutMs: 150 });
    expect(result).toMatchObject({ kind: "error", code: "TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("reports connection failures as NETWORK errors", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const deadPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const result = await postWebhook({
      url: `http://receiver.test:${deadPort}/`,
      body: Buffer.from("x"),
      headers: {},
      timeoutMs: 2_000,
      ssrf: LOCAL,
    });
    expect(result).toMatchObject({ kind: "error", code: "NETWORK" });
  });

  it("blocks private destinations under the default (strict) SSRF policy without connecting", async () => {
    const before = hits.length;
    const result = await postWebhook({
      url: url("/ok"),
      body: Buffer.from("x"),
      headers: {},
      timeoutMs: 2_000,
      ssrf: { resolver },
    });
    expect(result).toMatchObject({ kind: "error", code: "SSRF_BLOCKED" });
    expect(hits.length).toBe(before);
  });

  it("blocks cloud metadata even when private destinations are allowed", async () => {
    const result = await postWebhook({
      url: "http://169.254.169.254/latest/meta-data/",
      body: Buffer.from("x"),
      headers: {},
      timeoutMs: 2_000,
      ssrf: { allowPrivate: true },
    });
    expect(result).toMatchObject({ kind: "error", code: "SSRF_BLOCKED" });
  });
});
