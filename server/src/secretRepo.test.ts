// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test (real SQLite via Prisma) — encrypted secret persistence and master-key rotation.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "./db.js";
import { storeSecret, getSecret, listSecretsMasked, rotateMasterKey } from "./secretRepo.js";

const masterKey = () => randomBytes(32);
const OPENROUTER_KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";

beforeEach(async () => {
  await prisma.secret.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("secretRepo (SPEC §11.1)", () => {
  it("round-trips a stored secret through AES-256-GCM", async () => {
    const mk = masterKey();
    await storeSecret("openrouter", OPENROUTER_KEY, mk);
    expect(await getSecret("openrouter", mk)).toBe(OPENROUTER_KEY);
  });

  it("persists only ciphertext/iv/authTag — never the plaintext or the master key", async () => {
    const mk = masterKey();
    await storeSecret("openrouter", OPENROUTER_KEY, mk);
    const row = await prisma.secret.findUnique({ where: { name: "openrouter" } });
    expect(row?.ciphertext).toBeTruthy();
    expect(row?.iv).toBeTruthy();
    expect(row?.authTag).toBeTruthy();
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain(OPENROUTER_KEY);
    expect(serialized).not.toContain(mk.toString("base64"));
  });

  it("upserts: storing the same name twice keeps a single, latest value", async () => {
    const mk = masterKey();
    await storeSecret("openrouter", "first", mk);
    await storeSecret("openrouter", "second", mk);
    expect(await prisma.secret.count()).toBe(1);
    expect(await getSecret("openrouter", mk)).toBe("second");
  });

  it("returns null for an unknown secret", async () => {
    expect(await getSecret("missing", masterKey())).toBeNull();
  });

  it("fails to decrypt under a wrong master key", async () => {
    await storeSecret("openrouter", OPENROUTER_KEY, masterKey());
    await expect(getSecret("openrouter", masterKey())).rejects.toBeDefined();
  });

  it("lists secrets masked, never revealing the plaintext", async () => {
    const mk = masterKey();
    await storeSecret("openrouter", OPENROUTER_KEY, mk);
    const listed = await listSecretsMasked(mk);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("openrouter");
    expect(listed[0]?.masked).not.toContain(OPENROUTER_KEY);
    expect(listed[0]?.masked).toContain(OPENROUTER_KEY.slice(-4));
  });

  it("rotates the master key: re-encrypts so secrets decrypt under the new key only", async () => {
    const oldKey = masterKey();
    const newKey = masterKey();
    await storeSecret("openrouter", OPENROUTER_KEY, oldKey);
    const count = await rotateMasterKey(oldKey, newKey);
    expect(count).toBe(1);
    expect(await getSecret("openrouter", newKey)).toBe(OPENROUTER_KEY);
    await expect(getSecret("openrouter", oldKey)).rejects.toBeDefined();
  });
});
