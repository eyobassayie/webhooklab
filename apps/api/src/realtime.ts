import type { Server } from "socket.io";
import {
  SOCKET_EVENTS,
  workspaceRoom,
  type DeliveryEventMessage,
  type EventReceivedPayload,
} from "@webhooklab/shared";

export interface Realtime {
  eventReceived(workspaceId: string, payload: EventReceivedPayload): void;
  /** Emits `message.type` (delivery.*) to the delivery's workspace room. */
  deliveryEvent(message: DeliveryEventMessage): void;
}

export const noopRealtime: Realtime = { eventReceived() {}, deliveryEvent() {} };

export function socketRealtime(io: Server): Realtime {
  return {
    eventReceived(workspaceId, payload) {
      io.to(workspaceRoom(workspaceId)).emit(SOCKET_EVENTS.EVENT_RECEIVED, payload);
    },
    deliveryEvent({ type, ...payload }) {
      io.to(workspaceRoom(payload.workspaceId)).emit(type, payload);
    },
  };
}
