import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { io as connect, type Socket } from "socket.io-client";
import { SOCKET_EVENTS, type EventReceivedPayload, type SocketAck } from "@webhooklab/shared";
import { createServer } from "../src/server";
import { createEndpoint, registerUser } from "./helpers";

const server = createServer();
let url: string;
const sockets: Socket[] = [];

beforeAll(async () => {
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  url = `http://localhost:${(server.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await new Promise<void>((resolve) => server.io.close(() => resolve()));
});

function client(opts: { token?: string; cookie?: string } = {}) {
  const socket = connect(url, {
    auth: opts.token ? { token: opts.token } : {},
    extraHeaders: opts.cookie ? { cookie: opts.cookie } : {},
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  sockets.push(socket);
  return socket;
}

const connected = (socket: Socket) =>
  new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });

const rejected = (socket: Socket) =>
  new Promise<Error & { data?: { code: string } }>((resolve, reject) => {
    socket.once("connect", () => reject(new Error("unexpectedly connected")));
    socket.once("connect_error", resolve);
  });

const join = (socket: Socket, workspaceId: unknown) =>
  socket.timeout(2_000).emitWithAck(SOCKET_EVENTS.JOIN_WORKSPACE, { workspaceId }) as Promise<SocketAck>;

const nextEvent = (socket: Socket, ms = 3_000) =>
  new Promise<EventReceivedPayload>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no event.received")), ms);
    socket.once(SOCKET_EVENTS.EVENT_RECEIVED, (payload: EventReceivedPayload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

/** Resolves true if any event.received arrives within `ms`. */
const receivesAny = (socket: Socket, ms: number) =>
  new Promise<boolean>((resolve) => {
    const onEvent = () => resolve(true);
    socket.once(SOCKET_EVENTS.EVENT_RECEIVED, onEvent);
    setTimeout(() => {
      socket.off(SOCKET_EVENTS.EVENT_RECEIVED, onEvent);
      resolve(false);
    }, ms);
  });

describe("Socket.IO", () => {
  it("serves the HTTP long-polling handshake (the transport browsers start with)", async () => {
    const res = await request(server.httpServer).get("/socket.io/?EIO=4&transport=polling");
    expect(res.status).toBe(200);
    expect(res.text).toContain('"sid"');
  });

  it("delivers events to a client using the polling transport", async () => {
    const a = await registerUser("sock-poll");
    const ep = await createEndpoint(a);
    const socket = connect(url, {
      auth: { token: a.accessToken },
      transports: ["polling"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    await connected(socket);
    expect(await join(socket, a.workspace.id)).toEqual({ ok: true });

    const incoming = nextEvent(socket);
    const res = await request(server.httpServer).post(`/in/${ep.publicId}`).send("poll").expect(202);
    expect((await incoming).id).toBe(res.body.data.id);
  });

  it("rejects connections without a token", async () => {
    const err = await rejected(client());
    expect(err.message).toBe("Authentication required");
    expect(err.data).toEqual({ code: "UNAUTHORIZED" });
  });

  it("rejects connections with an invalid token", async () => {
    const err = await rejected(client({ token: "not.a.jwt" }));
    expect(err.data).toEqual({ code: "INVALID_TOKEN" });
  });

  it("accepts the access_token cookie", async () => {
    const a = await registerUser("sock-cookie");
    const socket = client({ cookie: `access_token=${a.accessToken}` });
    await connected(socket);
    expect(await join(socket, a.workspace.id)).toEqual({ ok: true });
  });

  it("refuses to join another user's workspace room and receives none of its events", async () => {
    const a = await registerUser("sock-a");
    const b = await registerUser("sock-b");
    const bEndpoint = await createEndpoint(b);

    const socket = client({ token: a.accessToken });
    await connected(socket);

    expect(await join(socket, b.workspace.id)).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "Workspace not found" },
    });
    expect(await join(socket, "not-a-uuid")).toMatchObject({ ok: false });

    const leaked = receivesAny(socket, 500);
    await request(server.httpServer).post(`/in/${bEndpoint.publicId}`).send("secret").expect(202);
    expect(await leaked).toBe(false);
  });

  it("delivers event.received in real time to a member of the workspace", async () => {
    const a = await registerUser("sock-live");
    const ep = await createEndpoint(a);

    const socket = client({ token: a.accessToken });
    await connected(socket);
    expect(await join(socket, a.workspace.id)).toEqual({ ok: true });

    const incoming = nextEvent(socket);
    const body = '{"live":true}';
    const res = await request(server.httpServer)
      .post(`/in/${ep.publicId}`)
      .set("Content-Type", "application/json")
      .send(body)
      .expect(202);

    expect(await incoming).toEqual({
      id: res.body.data.id,
      endpointId: ep.id,
      method: "POST",
      contentType: "application/json",
      byteSize: Buffer.byteLength(body),
      receivedAt: expect.any(String),
    });
  });
});
