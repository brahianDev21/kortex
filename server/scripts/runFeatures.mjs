// SPDX-License-Identifier: AGPL-3.0-or-later
// Cross-platform launcher for the Cucumber feature suite. We set DATABASE_URL *here*, then spawn
// cucumber-js with the same env so Prisma picks up the dedicated `features.db` BEFORE any .ts
// module is loaded. This keeps the runner portable — no `cross-env`, no shell-specific syntax.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const cucumberBin = path.resolve(here, "..", "node_modules", "@cucumber", "cucumber", "bin", "cucumber-js");

const env = {
  ...process.env,
  DATABASE_URL: "file:./features.db",
  // Tell cucumber where the config lives (the script name doesn't auto-resolve when launched
  // through node).
  CUCUMBER_CONFIG_PATH: path.resolve(here, "..", "cucumber.mjs"),
};

const child = spawn(
  process.execPath,
  [cucumberBin],
  { stdio: "inherit", env, cwd: path.resolve(here, "..") }
);

child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", (err) => {
  console.error("Failed to start cucumber-js:", err);
  process.exit(1);
});