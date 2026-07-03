// SPDX-License-Identifier: AGPL-3.0-or-later
// Server entrypoint. Order: validate the master key (SPEC §11.1) → ensure an access token exists →
// build and listen. Migrations are applied out-of-band via `npm run migrate` (SPEC §6.1).
import { resolveConfig } from "./config.js";
import { loadMasterKey } from "./crypto/masterKey.js";
import { buildServer } from "./server.js";
import { ensureAccessToken, getAccessTokenHash } from "./workspaceRepo.js";
import { pruneRevisions } from "./revisionRepo.js";
import { prisma } from "./db.js";

async function main(): Promise<void> {
  const cfg = resolveConfig(process.env);

  // Fails fast in production if KORTEX_MASTER_KEY is missing/invalid; warns in development.
  const masterKey = loadMasterKey(process.env, cfg.mode);

  const { token, created } = await ensureAccessToken();
  if (created && token) {
    console.log(
      `\n  Kortex access token (shown once — store it and use it as a Bearer token):\n    ${token}\n`
    );
  }

  // One-shot maintenance sweep: drop revisions older than 30 days (SPEC §6). Not a background timer —
  // reactive posture (§2) is about LLM/agent runs, and this is plain DB housekeeping at startup.
  const pruned = await pruneRevisions();
  if (pruned > 0) console.log(`Pruned ${pruned} revision(s) older than 30 days.`);

  const app = await buildServer({ tokenHash: await getAccessTokenHash(), masterKey });
  await app.listen({ host: cfg.host, port: cfg.port });
  console.log(
    `Kortex backend listening on http://${cfg.host}:${cfg.port} ` +
      `(${cfg.mode}${cfg.exposed ? ", network-exposed" : ", localhost only"})`
  );
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
