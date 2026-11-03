/** Max accepted inbound request body, in bytes (1 MiB). */
export const MAX_REQUEST_SIZE = 1_048_576;

/** Max outbound delivery attempts before a delivery is marked FAILED. */
export const MAX_DELIVERY_ATTEMPTS = 8;

/** Timeout for a single outbound delivery request, in ms. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/** Response bodies stored on DeliveryAttempt are truncated to this many bytes. */
export const MAX_STORED_RESPONSE_BODY = 65_536;
