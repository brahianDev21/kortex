// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test (real SQLite via Prisma) — proves the access token is persisted hashed only, and the
// onboarding settings (palette / default model / onboarded) round-trip (SPEC §8.1, §9, §11.3).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "./db.js";
import {
  ensureAccessToken,
  getAccessTokenHash,
  getWorkspace,
  updateWorkspace,
  completeOnboarding,
  getOnboardingStatus,
} from "./workspaceRepo.js";
import { hashToken, verifyToken } from "./auth/token.js";
import { storeSecret } from "./secretRepo.js";
import { OPENROUTER_SECRET } from "./gateway/factory.js";

beforeEach(async () => {
  await prisma.secret.deleteMany();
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

describe("workspace onboarding settings (SPEC §8.1, §9)", () => {
  const masterKey = randomBytes(32);

  it("creates the singleton workspace on first access", async () => {
    expect(await prisma.workspace.count()).toBe(0);
    const ws = await getWorkspace();
    expect(ws.id).toBeTruthy();
    expect(ws.onboarded).toBe(false);
    // a second call reuses the same row, never a second one
    const again = await getWorkspace();
    expect(again.id).toBe(ws.id);
    expect(await prisma.workspace.count()).toBe(1);
  });

  it("patches palette and default model, and completeOnboarding flips the flag", async () => {
    await updateWorkspace({ paletteId: "forest", defaultModel: "anthropic/claude-sonnet-5" });
    let ws = await getWorkspace();
    expect(ws.paletteId).toBe("forest");
    expect(ws.defaultModel).toBe("anthropic/claude-sonnet-5");
    expect(ws.onboarded).toBe(false);

    ws = await completeOnboarding();
    expect(ws.onboarded).toBe(true);
  });

  it("reports hasModelKey only once an OpenRouter key is stored", async () => {
    let status = await getOnboardingStatus(masterKey);
    expect(status).toMatchObject({ onboarded: false, paletteId: null, hasModelKey: false });

    await storeSecret(OPENROUTER_SECRET, "sk-or-REALKEY", masterKey);
    status = await getOnboardingStatus(masterKey);
    expect(status.hasModelKey).toBe(true);
  });
});
