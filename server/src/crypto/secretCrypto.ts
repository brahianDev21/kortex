// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Secret encryption at rest (SPEC §11.1, §6). A data-encryption key (DEK) is derived from the
// operator's KORTEX_MASTER_KEY via HKDF-SHA256, and each secret is sealed with AES-256-GCM using a
// fresh random IV. The master key is never stored; see masterKey.ts for how it is loaded.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/** The encrypted-at-rest shape persisted for a `Secret` row (all fields base64). */
export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
}

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96-bit nonce, the standard for GCM
const KEY_BYTES = 32; // AES-256
/** Fixed application salt for HKDF; versioned so we can rotate the derivation scheme later. */
const HKDF_SALT = Buffer.from("kortex-secret-v1");
/** Default derivation context used by the encrypt/decrypt path. */
const DEFAULT_INFO = "kortex/secret";

/** Derive a 32-byte DEK from the master key via HKDF-SHA256 (SPEC §11.1). */
export function deriveKey(masterKey: Buffer, info: string = DEFAULT_INFO): Buffer {
  const derived = hkdfSync("sha256", masterKey, HKDF_SALT, Buffer.from(info), KEY_BYTES);
  return Buffer.from(derived);
}

/** Encrypt a plaintext secret under the master key. */
export function encryptSecret(plaintext: string, masterKey: Buffer): EncryptedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, deriveKey(masterKey), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

/**
 * Decrypt a secret. Throws if the master key is wrong or the ciphertext/authTag was tampered with
 * (GCM authentication), and never leaks plaintext in that error.
 */
export function decryptSecret(secret: EncryptedSecret, masterKey: Buffer): string {
  const decipher = createDecipheriv(
    ALGORITHM,
    deriveKey(masterKey),
    Buffer.from(secret.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(secret.authTag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

/** Re-encrypt a secret from the old master key to a new one (key rotation, SPEC §11.1). */
export function reEncryptSecret(
  secret: EncryptedSecret,
  oldKey: Buffer,
  newKey: Buffer
): EncryptedSecret {
  return encryptSecret(decryptSecret(secret, oldKey), newKey);
}

/**
 * Produce a display-safe representation of a secret that reveals only a short suffix — used so the
 * API never returns plaintext keys (SPEC §11.2 / secret-encryption.feature).
 */
export function maskSecret(plaintext: string): string {
  if (plaintext.length <= 4) return "•".repeat(8);
  return `${plaintext.slice(0, 2)}…${"•".repeat(4)}${plaintext.slice(-4)}`;
}
