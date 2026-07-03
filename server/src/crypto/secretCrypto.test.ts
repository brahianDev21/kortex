// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import {
  deriveKey,
  encryptSecret,
  decryptSecret,
  reEncryptSecret,
  maskSecret,
  type EncryptedSecret,
} from "./secretCrypto.js";

const masterKey = () => randomBytes(32);
const OPENROUTER_KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";

describe("deriveKey (HKDF)", () => {
  it("returns a 32-byte data-encryption key", () => {
    expect(deriveKey(masterKey())).toHaveLength(32);
  });

  it("is deterministic for the same master key and info", () => {
    const mk = masterKey();
    expect(deriveKey(mk, "openrouter").equals(deriveKey(mk, "openrouter"))).toBe(true);
  });

  it("differs when the master key differs", () => {
    expect(deriveKey(masterKey(), "openrouter").equals(deriveKey(masterKey(), "openrouter"))).toBe(
      false
    );
  });

  it("differs when the info/context differs", () => {
    const mk = masterKey();
    expect(deriveKey(mk, "openrouter").equals(deriveKey(mk, "smtp"))).toBe(false);
  });

  it("does not return the master key itself (it is derived, SPEC §11.1)", () => {
    const mk = masterKey();
    expect(deriveKey(mk).equals(mk)).toBe(false);
  });
});

describe("encryptSecret / decryptSecret (AES-256-GCM)", () => {
  it("round-trips a secret back to the original plaintext", () => {
    const mk = masterKey();
    const enc = encryptSecret(OPENROUTER_KEY, mk);
    expect(decryptSecret(enc, mk)).toBe(OPENROUTER_KEY);
  });

  it("stores ciphertext, iv and authTag as non-empty base64 (the Secret entity, SPEC §6)", () => {
    const enc = encryptSecret(OPENROUTER_KEY, masterKey());
    const isBase64 = (s: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length > 0;
    expect(isBase64(enc.ciphertext)).toBe(true);
    expect(isBase64(enc.iv)).toBe(true);
    expect(isBase64(enc.authTag)).toBe(true);
  });

  it("never stores the plaintext in the ciphertext", () => {
    const enc = encryptSecret(OPENROUTER_KEY, masterKey());
    const decoded = Buffer.from(enc.ciphertext, "base64").toString("latin1");
    expect(enc.ciphertext).not.toContain(OPENROUTER_KEY);
    expect(decoded).not.toContain(OPENROUTER_KEY);
  });

  it("uses a 12-byte (96-bit) IV", () => {
    const enc = encryptSecret(OPENROUTER_KEY, masterKey());
    expect(Buffer.from(enc.iv, "base64")).toHaveLength(12);
  });

  it("produces different ciphertext each time (random IV)", () => {
    const mk = masterKey();
    const a = encryptSecret(OPENROUTER_KEY, mk);
    const b = encryptSecret(OPENROUTER_KEY, mk);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.iv).not.toBe(b.iv);
  });

  it("fails decryption under a different master key (SPEC §11.1: wrong key)", () => {
    const enc = encryptSecret(OPENROUTER_KEY, masterKey());
    expect(() => decryptSecret(enc, masterKey())).toThrow();
  });

  it("fails decryption when the ciphertext is tampered with (GCM integrity)", () => {
    const mk = masterKey();
    const enc = encryptSecret(OPENROUTER_KEY, mk);
    const bytes = Buffer.from(enc.ciphertext, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    const tampered: EncryptedSecret = { ...enc, ciphertext: bytes.toString("base64") };
    expect(() => decryptSecret(tampered, mk)).toThrow();
  });

  it("fails decryption when the authTag is tampered with", () => {
    const mk = masterKey();
    const enc = encryptSecret(OPENROUTER_KEY, mk);
    const tag = Buffer.from(enc.authTag, "base64");
    tag[0] = (tag[0] ?? 0) ^ 0xff;
    const tampered: EncryptedSecret = { ...enc, authTag: tag.toString("base64") };
    expect(() => decryptSecret(tampered, mk)).toThrow();
  });
});

describe("reEncryptSecret (master key rotation, SPEC §11.1)", () => {
  it("re-encrypts so the secret decrypts under the new key to the same plaintext", () => {
    const oldKey = masterKey();
    const newKey = masterKey();
    const enc = encryptSecret(OPENROUTER_KEY, oldKey);
    const rotated = reEncryptSecret(enc, oldKey, newKey);
    expect(decryptSecret(rotated, newKey)).toBe(OPENROUTER_KEY);
  });

  it("leaves the rotated secret undecryptable under the old key", () => {
    const oldKey = masterKey();
    const newKey = masterKey();
    const rotated = reEncryptSecret(encryptSecret(OPENROUTER_KEY, oldKey), oldKey, newKey);
    expect(() => decryptSecret(rotated, oldKey)).toThrow();
  });
});

describe("maskSecret", () => {
  it("never reveals the full plaintext", () => {
    expect(maskSecret(OPENROUTER_KEY)).not.toContain(OPENROUTER_KEY);
  });

  it("keeps only a short recognizable suffix", () => {
    expect(maskSecret(OPENROUTER_KEY)).toContain(OPENROUTER_KEY.slice(-4));
  });
});
