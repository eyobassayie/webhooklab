import { createServer as createHttpServer } from "node:http";
import type { Server } from "socket.io";
import { createApp, type AppOptions } from "./app";
import { socketRealtime, type Realtime } from "./realtime";
import { attachSockets } from "./sockets";

/** HTTP server with the Express app and Socket.IO sharing one port. */
export function createServer(options: Omit<AppOptions, "realtime"> = {}) {
  // Express must be the server's request listener *before* Socket.IO attaches:
  // Socket.IO wraps existing listeners so it can claim /socket.io/ requests
  // (the HTTP long-polling transport browsers start with). A listener added
  // afterwards would also answer those requests with a 404.
  let realtime: Realtime | undefined;
  const app = createApp({
    ...options,
    realtime: { eventReceived: (workspaceId, payload) => realtime?.eventReceived(workspaceId, payload) },
  });
  const httpServer = createHttpServer(app);
  const io: Server = attachSockets(httpServer);
  realtime = socketRealtime(io);
  return { app, httpServer, io };
}
