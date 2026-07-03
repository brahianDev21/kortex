// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace persistence, incl. the single-user access token (SPEC §11.3, §6). Only the token hash is
// stored; the plaintext is returned once, at generation time, and never again.
import { prisma } from "./db.js";
import { generateToken, hashToken } from "./auth/token.js";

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
