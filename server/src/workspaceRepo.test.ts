// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test (real SQLite via Prisma) — proves the access token is persisted hashed only.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { ensureAccessToken, getAccessTokenHash } from "./workspaceRepo.js";
import { hashToken, verifyToken } from "./auth/token.js";

beforeEach(async () => {
  await prisma.workspace.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("workspace access token storage (SPEC §11.3)", () => {
  it("generates a token on first run and stores only its hash, never the plaintext", async () => {
    const { token, created } = await ensureAccessToken();
    expect(created).toBe(true);
    expect(token).toBeTruthy();

    const ws = await prisma.workspace.findFirst();
    expect(ws?.accessTokenHash).toBe(hashToken(token!));
    // the plaintext token must not appear anywhere in the persisted row
    expect(JSON.stringify(ws)).not.toContain(token!);
  });

  it("does not regenerate once a token exists", async () => {
    const first = await ensureAccessToken();
    const second = await ensureAccessToken();
    expect(second.created).toBe(false);
    expect(second.token).toBeNull();

    const hash = await getAccessTokenHash();
    expect(verifyToken(first.token!, hash!)).toBe(true);
  });
});
