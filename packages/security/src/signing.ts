import { createHmac, timingSafeEqual } from "node:crypto";

/** hex(HMAC-SHA256(secret, `${timestamp}.` + body)). The dot keeps timestamp and body unambiguous. */
export function computeSignature(secret: string, timestamp: number, body: Uint8Array): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
}

/** Signature headers for an outbound delivery. */
export function signWebhook(secret: string, body: Uint8Array, nowMs = Date.now()) {
  const timestamp = Math.floor(nowMs / 1000);
  return { timestamp, signature: `sha256=${computeSignature(secret, timestamp, body)}` };
}

export interface VerifyOptions {
  secret: string;
  body: Uint8Array;
  /** `X-WebhookLab-Signature` value: `sha256=<hex>`. */
  signature: string | undefined;
  /** `X-WebhookLab-Timestamp` value: unix seconds. */
  timestamp: string | number | undefined;
  /** Max allowed clock difference, to bound replay of captured requests. */
  toleranceSec?: number;
  nowMs?: number;
}

/** Receiver-side check, constant-time on the digest. */
export function verifyWebhookSignature({
  secret,
  body,
  signature,
  timestamp,
  toleranceSec = 300,
  nowMs = Date.now(),
}: VerifyOptions): boolean {
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature ?? "");
  const ts = Number(timestamp);
  if (!match || !Number.isInteger(ts)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > toleranceSec) return false;

  const expected = Buffer.from(computeSignature(secret, ts, body), "hex");
  const given = Buffer.from(match[1]!, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
