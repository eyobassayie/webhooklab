import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96-bit nonce, the GCM standard
const TAG_BYTES = 16; // full 128-bit tag; shorter tags are rejected on decrypt

export class DecryptionError extends Error {
  constructor(message = "Failed to decrypt secret") {
    super(message);
    this.name = "DecryptionError";
  }
}

function keyFrom(encryptionKeyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(encryptionKeyHex)) {
    throw new Error("Encryption key must be 64 hex characters (32 bytes)");
  }
  return Buffer.from(encryptionKeyHex, "hex");
}

/**
 * AES-256-GCM with a fresh random IV per call.
 * Output: `iv:authTag:ciphertext`, each part base64.
 */
export function encryptSecret(plaintext: string, encryptionKeyHex: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyFrom(encryptionKeyHex), iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((b) => b.toString("base64")).join(":");
}

/** Verifies the auth tag; throws DecryptionError on tampering, wrong key or bad format. */
export function decryptSecret(encrypted: string, encryptionKeyHex: string): string {
  const key = keyFrom(encryptionKeyHex);
  const parts = encrypted.split(":");
  if (parts.length !== 3) throw new DecryptionError("Malformed encrypted secret");

  const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64")) as [Buffer, Buffer, Buffer];
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new DecryptionError("Malformed encrypted secret");
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new DecryptionError();
  }
}

/** Signing secret handed to destination owners: `whsec_` + 32 random bytes as hex. */
export function generateSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("hex")}`;
}
