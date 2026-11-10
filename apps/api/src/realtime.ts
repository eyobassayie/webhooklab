import type { Server } from "socket.io";
import { SOCKET_EVENTS, workspaceRoom, type EventReceivedPayload } from "@webhooklab/shared";

export interface Realtime {
  eventReceived(workspaceId: string, payload: EventReceivedPayload): void;
}

export const noopRealtime: Realtime = { eventReceived() {} };

export function socketRealtime(io: Server): Realtime {
  return {
    eventReceived(workspaceId, payload) {
      io.to(workspaceRoom(workspaceId)).emit(SOCKET_EVENTS.EVENT_RECEIVED, payload);
    },
  };
}
