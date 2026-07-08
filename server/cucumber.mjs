// SPDX-License-Identifier: AGPL-3.0-or-later
// Cucumber-js runner config (Kortex). Only the two features bound to a step harness are listed — the
// remaining Gherkin specs in /features are intentionally omitted until their bindings land, so the
// runner does not report them as "undefined".
export default {
  paths: [
    "../features/authentication.feature",
    "../features/agent-block-editing.feature",
    "../features/dashboard.feature",
  ],
  import: ["features/steps/**/*.ts"],
  // tsx is needed so Cucumber can load our TypeScript step modules directly under ESM. Cucumber-js
  // v11 calls the loader via require() internally — leaving the loader out of the launcher avoids
  // double-registering tsx (which would trip Node's "must be loaded with --import" guard).
  requireModule: ["tsx/esm"],
  format: [["progress"]],
  // Pending steps are allowed in this slice — we mark non-backend-observable scenarios with `pending()`
  // rather than leaving them undefined, so a scenario under construction does not fail the run.
  strict: false,
};