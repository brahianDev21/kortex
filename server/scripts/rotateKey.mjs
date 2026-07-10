// SPDX-License-Identifier: AGPL-3.0-or-later
// Rotate the master encryption key (SPEC §11.1). Every Secret row is re-encrypted in place from the
// old key to the new one; the master key itself is never persisted, so the operator must swap
// KORTEX_MASTER_KEY over to the new value before restarting the server. Mirror of resetToken.mjs —
// ESM script run via `node scripts/rotateKey.mjs`, no server boot required.
//
// The decode/validate step is duplicated inline rather than importing `loadMasterKey` from
// src/crypto/masterKey.ts to avoid forcing this script through the tsx loader and to keep operator
// tooling runnable in plain Node. Keep the rules in sync with `loadMasterKey`: base64 → exactly 32
// raw bytes, no padding/format magic.
import { PrismaClient } from "@prisma/client";
import { rotateMasterKey } from "../src/secretRepo.js";

const KEY_BYTES = 32;

function loadKey(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    throw new Error(`${name} is not set.`);
  }
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length !== KEY_BYTES) {
    throw new Error(
      `${name} must be a base64-encoded ${KEY_BYTES}-byte key (decoded ${decoded.length} bytes).`
    );
  }
  return decoded;
}

const prisma = new PrismaClient();

try {
  let oldKey;
  let newKey;
  try {
    oldKey = loadKey(process.env, "KORTEX_MASTER_KEY");
    newKey = loadKey(process.env, "KORTEX_NEW_MASTER_KEY");
  } catch (err) {
    console.error(`rotateKey: ${err.message}`);
    console.error(
      "Usage: set KORTEX_MASTER_KEY (current) and KORTEX_NEW_MASTER_KEY (target) to two distinct " +
        "base64-encoded 32-byte keys, then re-run `npm run key:rotate`."
    );
    process.exit(1);
  }

  const count = await rotateMasterKey(oldKey, newKey);
  console.log(`Re-encrypted ${count} secret${count === 1 ? "" : "s"} under the new master key.`);
  console.log(
    "Now set KORTEX_MASTER_KEY to the new value (and unset KORTEX_NEW_MASTER_KEY) before " +
      "restarting the server. The new key was never written to the database."
  );
} finally {
  await prisma.$disconnect();
}