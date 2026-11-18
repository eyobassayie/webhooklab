import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { DELIVERY_EVENTS_CHANNEL, type DeliveryEventMessage } from "@webhooklab/shared";

export type PublishDeliveryEvent = (message: DeliveryEventMessage) => Promise<void>;

/** Best-effort status fan-out; delivery state in Postgres stays the source of truth. */
export function deliveryEventPublisher(redis: Redis, logger: Logger): PublishDeliveryEvent {
  return async (message) => {
    try {
      await redis.publish(DELIVERY_EVENTS_CHANNEL, JSON.stringify(message));
    } catch (err) {
      logger.warn({ err, type: message.type, deliveryId: message.deliveryId }, "failed to publish delivery event");
    }
  };
}
