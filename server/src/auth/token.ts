// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Single-user access token (SPEC §11.3). The token is a 256-bit random value; because it is
// high-entropy (not a human password), a fast SHA-256 hash is sufficient at rest — we do not need a
// slow KDF like bcrypt. Only the hash is ever persisted; comparison is constant-time.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const PREFIX = "kxt_";

/** Generate a new access token: `kxt_` + base64url(32 random bytes). */
export function generateToken(): string {
  return PREFIX + randomBytes(32).toString("base64url");
}

/** SHA-256 hex digest of the token — this is what gets stored. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time check of a presented token against its stored hash. Never throws. */
export function verifyToken(token: string, storedHash: string): boolean {
  const presented = Buffer.from(hashToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (stored.length !== presented.length) return false;
  return timingSafeEqual(presented, stored);
}
