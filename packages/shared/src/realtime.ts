import { z } from "zod";

export const workspaceRoom = (workspaceId: string) => `workspace:${workspaceId}`;

export const SOCKET_EVENTS = {
  /** client → server, with ack: join a workspace room. */
  JOIN_WORKSPACE: "workspace:join",
  /** client → server, with ack: leave a workspace room. */
  LEAVE_WORKSPACE: "workspace:leave",
  /** server → client: an incoming webhook was captured. */
  EVENT_RECEIVED: "event.received",
} as const;

export const JoinWorkspaceSchema = z.object({ workspaceId: z.uuid() });
export type JoinWorkspacePayload = z.infer<typeof JoinWorkspaceSchema>;

export type SocketAck =
  | { ok: true }
  | { ok: false; error: { code: string; message: string } };

export interface EventReceivedPayload {
  id: string;
  endpointId: string;
  method: string;
  contentType: string | null;
  byteSize: number;
  receivedAt: string;
}
