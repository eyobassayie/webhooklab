import type { Server as HttpServer } from "node:http";
import { parseCookie } from "cookie";
import { Server, type Socket } from "socket.io";
import {
  JoinWorkspaceSchema,
  SOCKET_EVENTS,
  workspaceRoom,
  type SocketAck,
} from "@webhooklab/shared";
import { env } from "../env";
import { logger } from "../logger";
import { ACCESS_COOKIE } from "../lib/cookies";
import { verifyAccessToken } from "../lib/tokens";
import { findMembership } from "../services/workspace.service";

interface SocketData {
  userId: string;
}

type AppSocket = Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>;
type Ack = (response: SocketAck) => void;

function connectError(code: string, message: string) {
  return Object.assign(new Error(message), { data: { code } });
}

function tokenFrom(socket: Socket): string | undefined {
  const auth: unknown = socket.handshake.auth?.token;
  if (typeof auth === "string" && auth.length > 0) return auth;
  const cookieHeader = socket.handshake.headers.cookie;
  return cookieHeader ? parseCookie(cookieHeader)[ACCESS_COOKIE] : undefined;
}

function safeAck(ack: unknown): Ack {
  return typeof ack === "function" ? (ack as Ack) : () => {};
}

export function attachSockets(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: [env.APP_URL], credentials: true },
    serveClient: false,
  });

  // Every connection must carry a valid access token (auth.token or cookie).
  io.use((socket, next) => {
    const token = tokenFrom(socket);
    if (!token) return next(connectError("UNAUTHORIZED", "Authentication required"));
    try {
      (socket as AppSocket).data.userId = verifyAccessToken(token).userId;
      next();
    } catch {
      next(connectError("INVALID_TOKEN", "Invalid or expired access token"));
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AppSocket;
    const log = logger.child({ socketId: socket.id, userId: socket.data.userId });

    socket.on(SOCKET_EVENTS.JOIN_WORKSPACE, async (payload: unknown, ack: unknown) => {
      const reply = safeAck(ack);
      const parsed = JoinWorkspaceSchema.safeParse(payload);
      // Same answer for malformed, unknown and foreign workspaces.
      const membership = parsed.success
        ? await findMembership(socket.data.userId, parsed.data.workspaceId).catch((err: unknown) => {
            log.error({ err }, "membership lookup failed");
            return null;
          })
        : null;
      if (!membership) {
        return reply({ ok: false, error: { code: "NOT_FOUND", message: "Workspace not found" } });
      }
      await socket.join(workspaceRoom(membership.workspaceId));
      reply({ ok: true });
    });

    socket.on(SOCKET_EVENTS.LEAVE_WORKSPACE, async (payload: unknown, ack: unknown) => {
      const parsed = JoinWorkspaceSchema.safeParse(payload);
      if (parsed.success) await socket.leave(workspaceRoom(parsed.data.workspaceId));
      safeAck(ack)({ ok: true });
    });
  });

  return io;
}
