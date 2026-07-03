// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { generateToken, hashToken, verifyToken } from "./token.js";

describe("generateToken", () => {
  it("produces a prefixed, high-entropy token", () => {
    const token = generateToken();
    expect(token.startsWith("kxt_")).toBe(true);
    // kxt_ + base64url of 32 bytes (~43 chars)
    expect(token.length).toBeGreaterThanOrEqual(40);
  });

  it("produces a unique token every time", () => {
    const seen = new Set(Array.from({ length: 100 }, () => generateToken()));
    expect(seen.size).toBe(100);
  });
});

describe("hashToken", () => {
  it("never returns the plaintext token (SPEC §11.3: stored hashed only)", () => {
    const token = generateToken();
    const hash = hashToken(token);
    expect(hash).not.toContain(token);
    expect(hash).not.toBe(token);
  });

  it("is deterministic for the same token", () => {
    const token = generateToken();
    expect(hashToken(token)).toBe(hashToken(token));
  });

  it("differs for different tokens", () => {
    expect(hashToken(generateToken())).not.toBe(hashToken(generateToken()));
  });
});

describe("verifyToken", () => {
  it("accepts the correct token against its stored hash", () => {
    const token = generateToken();
    expect(verifyToken(token, hashToken(token))).toBe(true);
  });

  it("rejects a wrong token", () => {
    const hash = hashToken(generateToken());
    expect(verifyToken(generateToken(), hash)).toBe(false);
  });

  it("rejects an empty or malformed stored hash without throwing", () => {
    const token = generateToken();
    expect(verifyToken(token, "")).toBe(false);
    expect(verifyToken(token, "not-a-hash")).toBe(false);
  });
});
