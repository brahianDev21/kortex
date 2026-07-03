// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vitest/config";

// Integration tests run against a throwaway SQLite file (never the dev DB). globalSetup applies
// migrations once; test.env points the Prisma client in each worker at the same file.
const TEST_DATABASE_URL = "file:./test.db";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    env: { DATABASE_URL: TEST_DATABASE_URL },
    globalSetup: ["./vitest.globalSetup.ts"],
    // Integration tests share one SQLite file (single-writer). Run files sequentially so their
    // per-file table cleanups don't race across parallel workers.
    fileParallelism: false,
  },
});
