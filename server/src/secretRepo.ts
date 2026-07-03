// SPDX-License-Identifier: AGPL-3.0-or-later
// Encrypted secret persistence (SPEC §11.1, §6). Secrets are sealed with the slice-1 crypto and stored
// as `ciphertext/iv/authTag`; plaintext exists only transiently in memory and never leaves the server.
import { prisma } from "./db.js";
import {
  encryptSecret,
  decryptSecret,
  reEncryptSecret,
  maskSecret,
} from "./crypto/secretCrypto.js";

/** Encrypt and persist a secret, replacing any existing value with the same name. */
export async function storeSecret(
  name: string,
  plaintext: string,
  masterKey: Buffer
): Promise<void> {
  const { ciphertext, iv, authTag } = encryptSecret(plaintext, masterKey);
  await prisma.secret.upsert({
    where: { name },
    create: { name, ciphertext, iv, authTag },
    update: { ciphertext, iv, authTag },
  });
}

/** Decrypt and return a secret's plaintext, or null if it does not exist. Throws on a wrong key. */
export async function getSecret(name: string, masterKey: Buffer): Promise<string | null> {
  const row = await prisma.secret.findUnique({ where: { name } });
  if (!row) return null;
  return decryptSecret(row, masterKey);
}

/** List secrets in a display-safe form — the plaintext is masked and never returned in full. */
export async function listSecretsMasked(
  masterKey: Buffer
): Promise<Array<{ name: string; masked: string }>> {
  const rows = await prisma.secret.findMany({ orderBy: { name: "asc" } });
  return rows.map((row) => ({ name: row.name, masked: maskSecret(decryptSecret(row, masterKey)) }));
}

/** Re-encrypt every secret from the old master key to a new one. Returns how many were rotated. */
export async function rotateMasterKey(oldKey: Buffer, newKey: Buffer): Promise<number> {
  const rows = await prisma.secret.findMany();
  for (const row of rows) {
    const { ciphertext, iv, authTag } = reEncryptSecret(row, oldKey, newKey);
    await prisma.secret.update({ where: { name: row.name }, data: { ciphertext, iv, authTag } });
  }
  return rows.length;
}
