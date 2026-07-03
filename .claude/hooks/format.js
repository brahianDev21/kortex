#!/usr/bin/env node
/**
 * PostToolUse(Edit|Write|MultiEdit) format-on-save hook.
 * Runs the project-local Prettier on the edited file, but ONLY if Prettier is actually installed
 * (node_modules/.bin/prettier). Until the frontend/backend toolchain exists this no-ops silently,
 * so it never spams npx-download prompts or errors on a bare repo.
 *
 * Reads the hook payload as JSON on stdin.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  let filePath = "";
  try {
    filePath = JSON.parse(raw.replace(/^﻿/, ""))?.tool_input?.file_path ?? "";
  } catch {
    process.exit(0);
  }
  if (!filePath || !/\.(ts|tsx|js|jsx|json|css|md)$/.test(filePath)) process.exit(0);

  const bin = path.join(
    process.cwd(),
    "node_modules",
    ".bin",
    process.platform === "win32" ? "prettier.cmd" : "prettier"
  );
  if (!fs.existsSync(bin)) process.exit(0); // toolchain not installed yet → no-op

  spawnSync(bin, ["--write", "--log-level", "warn", filePath], {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  process.exit(0);
});
