import { Redis } from "ioredis";
import { DELIVERY_EVENTS_CHANNEL, DeliveryEventMessageSchema } from "@webhooklab/shared";
import { env } from "./env";
import { logger } from "./logger";
import type { Realtime } from "./realtime";

/**
 * Subscribes to the worker's delivery status channel and forwards each event
 * to its workspace's Socket.IO room. Uses a dedicated connection (subscriber
 * mode); ioredis re-subscribes automatically after a reconnect.
 */
export function bridgeDeliveryEvents(realtime: Realtime, redisUrl = env.REDIS_URL) {
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const log = logger.child({ component: "delivery-events-bridge" });

  let lastError: string | undefined;
  subscriber.on("error", (err) => {
    if (err.message !== lastError) log.warn({ err }, "subscriber connection error");
    lastError = err.message;
  });

  subscriber.on("message", (channel, raw) => {
    if (channel !== DELIVERY_EVENTS_CHANNEL) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return log.warn("ignoring non-JSON delivery event");
    }
    const parsed = DeliveryEventMessageSchema.safeParse(json);
    if (!parsed.success) return log.warn("ignoring malformed delivery event");
    realtime.deliveryEvent(parsed.data);
  });

  const ready = subscriber.subscribe(DELIVERY_EVENTS_CHANNEL).then(() => undefined);
  return {
    /** Resolves once the subscription is active. */
    ready,
    async close() {
      await subscriber.quit().catch(() => subscriber.disconnect());
    },
  };
}
