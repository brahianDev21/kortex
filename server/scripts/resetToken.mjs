// SPDX-License-Identifier: AGPL-3.0-or-later
// Re-issue the single-user access token (SPEC §11.3). The token is printed once, at creation, and
// stored only as a hash — no route reveals or regenerates it (see src/server.ts). Clearing the hash
// makes `ensureAccessToken()` mint and print a fresh one on the next boot, without touching pages,
// revisions or agent profiles. Lives in a file rather than a `-e` one-liner so the quoting works the
// same in PowerShell, cmd and bash.
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

try {
  const workspace = await prisma.workspace.findFirst();

  if (!workspace) {
    console.log("No workspace yet — just start the server; it mints a token on first boot.");
  } else if (!workspace.accessTokenHash) {
    console.log("The workspace already has no token. Start the server to have one printed.");
  } else {
    await prisma.workspace.update({
      where: { id: workspace.id },
      data: { accessTokenHash: null },
    });
    console.log("Old access token invalidated. Restart the server to have a new one printed once.");
  }
} finally {
  await prisma.$disconnect();
}
