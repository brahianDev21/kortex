// SPDX-License-Identifier: AGPL-3.0-or-later
// Applies committed Prisma migrations to the throwaway test database once, before the suite runs.
// Uses `migrate deploy` (never `db push`, per SPEC §6.1).
import { execSync } from "node:child_process";

const TEST_DATABASE_URL = "file:./test.db";

export default function setup(): void {
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "ignore",
  });
}
