/** Max accepted inbound request body, in bytes (1 MiB). */
export const MAX_REQUEST_SIZE = 1_048_576;

/** BullMQ queue carrying `{ deliveryId, workspaceId }` jobs. */
export const DELIVERY_QUEUE_NAME = "webhook-deliveries";
/** Periodic housekeeping jobs (event retention). */
export const MAINTENANCE_QUEUE_NAME = "webhooklab-maintenance";

/** Max outbound delivery attempts per dispatch before a delivery is marked FAILED. */
export const MAX_DELIVERY_ATTEMPTS = 5;

/** Timeout for a single outbound delivery request, in ms. */
export const DELIVERY_TIMEOUT_MS = 5_000;

/** Response bodies stored on DeliveryAttempt are truncated to this many characters. */
export const MAX_STORED_RESPONSE_BODY = 2_048;

/** Retry backoff defaults: exponential from the base, capped, with jitter. */
export const RETRY_BASE_DELAY_MS = 5_000;
export const RETRY_MAX_DELAY_MS = 300_000;

/**
 * Headers on every outbound delivery. The signature is
 * `sha256=` + hex(HMAC-SHA256(secret, `${timestamp}.` + rawBody bytes)).
 */
export const SIGNATURE_HEADERS = {
  SIGNATURE: "X-WebhookLab-Signature",
  TIMESTAMP: "X-WebhookLab-Timestamp",
  EVENT: "X-WebhookLab-Event",
  DELIVERY: "X-WebhookLab-Delivery",
} as const;

/** Outbox event type that requests a delivery attempt. */
export const OUTBOX_DELIVERY_REQUESTED = "delivery.requested";
