import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DecryptionError, decryptSecret, encryptSecret, generateSigningSecret } from "../src";

const KEY = randomBytes(32).toString("hex");
const OTHER_KEY = randomBytes(32).toString("hex");

/** Flips one bit in the given base64 part of `iv:tag:ciphertext`. */
function tamper(encrypted: string, part: 0 | 1 | 2): string {
  const parts = encrypted.split(":");
  const buf = Buffer.from(parts[part]!, "base64");
  buf[0]! ^= 0x01;
  parts[part] = buf.toString("base64");
  return parts.join(":");
}

describe("encryptSecret / decryptSecret (AES-256-GCM)", () => {
  it("round-trips, including unicode", () => {
    for (const secret of ["whsec_abc", "pässwörd 🔐 秘密", ""]) {
      expect(decryptSecret(encryptSecret(secret, KEY), KEY)).toBe(secret);
    }
  });

  it("produces iv:authTag:ciphertext with a 12-byte IV and 16-byte tag", () => {
    const parts = encryptSecret("hello", KEY).split(":");
    expect(parts).toHaveLength(3);
    expect(Buffer.from(parts[0]!, "base64")).toHaveLength(12);
    expect(Buffer.from(parts[1]!, "base64")).toHaveLength(16);
    expect(Buffer.from(parts[2]!, "base64")).toHaveLength(5);
  });

  it("uses a unique IV per call", () => {
    const outputs = Array.from({ length: 50 }, () => encryptSecret("same plaintext", KEY));
    const ivs = new Set(outputs.map((o) => o.split(":")[0]));
    expect(ivs.size).toBe(50);
    expect(new Set(outputs).size).toBe(50);
  });

  it("throws when the ciphertext, auth tag or IV is tampered with", () => {
    const encrypted = encryptSecret("top secret", KEY);
    for (const part of [0, 1, 2] as const) {
      expect(() => decryptSecret(tamper(encrypted, part), KEY)).toThrow(DecryptionError);
    }
  });

  it("throws with the wrong key", () => {
    expect(() => decryptSecret(encryptSecret("x", KEY), OTHER_KEY)).toThrow(DecryptionError);
  });

  it("rejects a truncated auth tag (no tag-shortening forgeries)", () => {
    const [iv, tag, ct] = encryptSecret("x", KEY).split(":");
    const short = Buffer.from(tag!, "base64").subarray(0, 4).toString("base64");
    expect(() => decryptSecret(`${iv}:${short}:${ct}`, KEY)).toThrow(DecryptionError);
  });

  it("rejects malformed input and bad keys", () => {
    expect(() => decryptSecret("not-encrypted", KEY)).toThrow(DecryptionError);
    expect(() => decryptSecret("a:b:c:d", KEY)).toThrow(DecryptionError);
    expect(() => encryptSecret("x", "abc")).toThrow(/64 hex/);
    expect(() => encryptSecret("x", "z".repeat(64))).toThrow(/64 hex/);
  });
});

describe("generateSigningSecret", () => {
  it("returns whsec_ + 32 random bytes as hex", () => {
    const a = generateSigningSecret();
    expect(a).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(generateSigningSecret()).not.toBe(a);
  });
});
