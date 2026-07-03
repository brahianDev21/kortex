#!/usr/bin/env node
/**
 * PostToolUse(Edit|Write|MultiEdit) auto-docs hook — SPEC §10 / Phase 1.5.
 * "Every change gets documented without manual effort."
 *
 * Appends a dated bullet under the `## [Unreleased]` heading of CHANGELOG.md recording which
 * source file was changed. Deterministic and cheap; richer prose summaries stay a human/`/code-review`
 * concern. Self-writes with fs (not the Edit tool), so it never re-triggers itself.
 *
 * Reads the hook payload as JSON on stdin. Skips config/meta files to avoid noise and loops.
 */
"use strict";

const fs = require("fs");
const path = require("path");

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
  if (!filePath) process.exit(0);

  const projectDir = process.cwd();
  const rel = path.relative(projectDir, filePath).split(path.sep).join("/");

  // Ignore meta/tooling files, the changelog itself, and anything outside the project.
  const ignore =
    rel.startsWith("..") ||
    rel.startsWith(".claude/") ||
    rel === "CHANGELOG.md" ||
    /(^|\/)(node_modules|dist|build|\.git|coverage)\//.test(rel + "/") ||
    /(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(rel);
  if (ignore) process.exit(0);

  const changelogPath = path.join(projectDir, "CHANGELOG.md");
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const entry = `- ${date} — changed \`${rel}\``;

  let content = "";
  try {
    content = fs.readFileSync(changelogPath, "utf8");
  } catch {
    content =
      "# Changelog\n\n" +
      "All notable changes to Kortex are documented here (auto-appended by the `changelog` hook, " +
      "SPEC §10). Format loosely follows Keep a Changelog.\n\n## [Unreleased]\n";
  }

  // Dedup: if this exact entry already exists in the Unreleased block, do nothing.
  if (content.includes(entry)) process.exit(0);

  const marker = "## [Unreleased]";
  if (content.includes(marker)) {
    content = content.replace(marker, `${marker}\n${entry}`);
  } else {
    content += `\n${marker}\n${entry}\n`;
  }

  try {
    fs.writeFileSync(changelogPath, content);
  } catch {
    /* non-fatal */
  }
  process.exit(0);
});
