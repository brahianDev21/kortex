#!/usr/bin/env node
/**
 * PreToolUse(Bash) guard — enforces SPEC §6.1: "No `prisma db push` against a real database."
 * Migrations are the source of truth (Prisma Migrate + `migrate deploy`). This blocks any
 * Bash command that would run `prisma db push`, and points the agent at the correct workflow.
 *
 * Reads the hook payload as JSON on stdin. Emits a PreToolUse deny decision on a match;
 * stays silent (exit 0) otherwise.
 */
"use strict";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  let command = "";
  try {
    command = JSON.parse(raw.replace(/^﻿/, ""))?.tool_input?.command ?? "";
  } catch {
    process.exit(0); // malformed payload → don't block
  }

  // Matches `prisma db push`, `npx prisma db push`, `pnpm prisma db push`, extra flags, etc.
  const dbPush = /(^|[\s;&|])(npx |pnpm |yarn |bunx )?prisma\s+db\s+push\b/i;
  if (dbPush.test(command)) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Blocked by SPEC §6.1: `prisma db push` is forbidden — it bypasses committed " +
            "migrations and can silently drift/destroy a real DB. Use `npx prisma migrate dev " +
            "--name <change>` in development (generates a committed migration), and rely on " +
            "`prisma migrate deploy` on server start for upgrades.",
        },
      })
    );
  }
  process.exit(0);
});
