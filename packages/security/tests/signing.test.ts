import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { computeSignature, signWebhook, verifyWebhookSignature } from "../src";

const SECRET = "whsec_test_secret";
const BODY = Buffer.from('{"type":"order.created" , "id": 1}\n');
const NOW = 1_800_000_000_000;

describe("HMAC signing", () => {
  it("signs `${timestamp}.` + raw body bytes with HMAC-SHA256", () => {
    const { timestamp, signature } = signWebhook(SECRET, BODY, NOW);
    expect(timestamp).toBe(1_800_000_000);
    const expected = createHmac("sha256", SECRET).update(Buffer.concat([Buffer.from(`${timestamp}.`), BODY])).digest("hex");
    expect(signature).toBe(`sha256=${expected}`);
  });

  it("is byte-exact: whitespace or binary differences change the signature", () => {
    const a = computeSignature(SECRET, 1, Buffer.from('{"a":1}'));
    expect(computeSignature(SECRET, 1, Buffer.from('{"a": 1}'))).not.toBe(a);
    expect(computeSignature(SECRET, 2, Buffer.from('{"a":1}'))).not.toBe(a);
    expect(computeSignature("other", 1, Buffer.from('{"a":1}'))).not.toBe(a);
    const bin = Buffer.from([0x00, 0xff, 0x80]);
    expect(computeSignature(SECRET, 1, bin)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("verifies a valid signature", () => {
    const { timestamp, signature } = signWebhook(SECRET, BODY, NOW);
    expect(verifyWebhookSignature({ secret: SECRET, body: BODY, signature, timestamp: String(timestamp), nowMs: NOW })).toBe(true);
  });

  it("rejects tampered body, wrong secret, altered timestamp and malformed headers", () => {
    const { timestamp, signature } = signWebhook(SECRET, BODY, NOW);
    const base = { secret: SECRET, body: BODY, signature, timestamp, nowMs: NOW };
    expect(verifyWebhookSignature({ ...base, body: Buffer.from(BODY.toString().replace("1", "2")) })).toBe(false);
    expect(verifyWebhookSignature({ ...base, secret: "whsec_wrong" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, timestamp: timestamp + 1 })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: signature.replace("sha256=", "") })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: `${signature}00` })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: "sha256=zz" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: undefined })).toBe(false);
    expect(verifyWebhookSignature({ ...base, timestamp: "abc" })).toBe(false);
  });

  it("rejects timestamps outside the tolerance window (replay)", () => {
    const { timestamp, signature } = signWebhook(SECRET, BODY, NOW);
    const later = (sec: number) => NOW + sec * 1000;
    const check = (nowMs: number) =>
      verifyWebhookSignature({ secret: SECRET, body: BODY, signature, timestamp, nowMs, toleranceSec: 300 });
    expect(check(later(300))).toBe(true);
    expect(check(later(301))).toBe(false);
    expect(check(later(-301))).toBe(false);
  });
});
