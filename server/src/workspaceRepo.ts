// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace persistence: the single-user access token (SPEC §11.3, §6) and the onboarding settings
// (palette, default model, onboarded flag — SPEC §8.1, §9). Only the token hash is stored; the plaintext
// is returned once, at generation time, and never again.
import type { Workspace } from "@prisma/client";
import { prisma } from "./db.js";
import { generateToken, hashToken } from "./auth/token.js";
import { getSecret } from "./secretRepo.js";
import { OPENROUTER_SECRET } from "./gateway/factory.js";

/** The stored access-token hash, or null before onboarding generates one. */
export async function getAccessTokenHash(): Promise<string | null> {
  const ws = await prisma.workspace.findFirst();
  return ws?.accessTokenHash ?? null;
}

/**
 * Ensure the workspace has an access token. On first run, generate one, store its hash, and return
 * the plaintext ONCE (`created: true`). If a token already exists, return `{ token: null }`.
 */
export async function ensureAccessToken(): Promise<{ token: string | null; created: boolean }> {
  const existing = await prisma.workspace.findFirst();
  if (existing?.accessTokenHash) return { token: null, created: false };

  const token = generateToken();
  const accessTokenHash = hashToken(token);
  if (existing) {
    await prisma.workspace.update({ where: { id: existing.id }, data: { accessTokenHash } });
  } else {
    await prisma.workspace.create({ data: { accessTokenHash } });
  }
  return { token, created: true };
}

/** The singleton workspace row, created bare on first access (mirrors `ensureAccessToken`). */
export async function getWorkspace(): Promise<Workspace> {
  const existing = await prisma.workspace.findFirst();
  return existing ?? (await prisma.workspace.create({ data: {} }));
}

/** Patch the provided onboarding settings on the singleton workspace. */
export async function updateWorkspace(input: {
  paletteId?: string;
  defaultModel?: string;
  name?: string;
}): Promise<Workspace> {
  const ws = await getWorkspace();
  return prisma.workspace.update({ where: { id: ws.id }, data: input });
}

/** Mark onboarding finished (SPEC §8.1). */
export async function completeOnboarding(): Promise<Workspace> {
  const ws = await getWorkspace();
  return prisma.workspace.update({ where: { id: ws.id }, data: { onboarded: true } });
}

export interface OnboardingStatus {
  onboarded: boolean;
  paletteId: string | null;
  defaultModel: string | null;
  /** Whether an OpenRouter key has been connected (never the key itself). */
  hasModelKey: boolean;
}

/** The client's view of onboarding progress — no secrets, only whether a model key is present. */
export async function getOnboardingStatus(masterKey: Buffer): Promise<OnboardingStatus> {
  const ws = await getWorkspace();
  const hasModelKey = (await getSecret(OPENROUTER_SECRET, masterKey)) !== null;
  return {
    onboarded: ws.onboarded,
    paletteId: ws.paletteId,
    defaultModel: ws.defaultModel,
    hasModelKey,
  };
}
