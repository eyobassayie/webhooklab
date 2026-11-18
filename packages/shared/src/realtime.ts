import { z } from "zod";
import { DeliveryStatus } from "./schemas";

export const workspaceRoom = (workspaceId: string) => `workspace:${workspaceId}`;

export const SOCKET_EVENTS = {
  /** client → server, with ack: join a workspace room. */
  JOIN_WORKSPACE: "workspace:join",
  /** client → server, with ack: leave a workspace room. */
  LEAVE_WORKSPACE: "workspace:leave",
  /** server → client: an incoming webhook was captured. */
  EVENT_RECEIVED: "event.received",
} as const;

/** Redis Pub/Sub channel: worker → API, forwarded to Socket.IO rooms. */
export const DELIVERY_EVENTS_CHANNEL = "webhooklab:delivery-events";

/** server → client delivery lifecycle events (the socket event name is the type). */
export const DELIVERY_EVENT_TYPES = [
  "delivery.queued",
  "delivery.started",
  "delivery.retrying",
  "delivery.succeeded",
  "delivery.failed",
  "delivery.cancelled",
] as const;
export const DeliveryEventType = z.enum(DELIVERY_EVENT_TYPES);
export type DeliveryEventType = z.infer<typeof DeliveryEventType>;

export const DeliveryEventMessageSchema = z.object({
  type: DeliveryEventType,
  deliveryId: z.uuid(),
  workspaceId: z.uuid(),
  status: DeliveryStatus,
  attemptCount: z.number().int().min(0),
});
/** Message on DELIVERY_EVENTS_CHANNEL. */
export type DeliveryEventMessage = z.infer<typeof DeliveryEventMessageSchema>;
/** Socket payload for delivery.* events. */
export type DeliveryEventPayload = Omit<DeliveryEventMessage, "type">;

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
