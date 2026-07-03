---
name: features
description: Run or dry-run Kortex's Gherkin acceptance specs in features/*.feature. Use when the user wants to check/execute the behavioral specs, validate scenarios against SPEC.md, or run a tag like @milestone0 / @phase1 / @security. Runs the Cucumber-js runner if present, otherwise a Gherkin parse dry-run.
---

# Run Kortex feature specs

The `.feature` files under `features/` are the behavioral acceptance spec (see `features/README.md`),
tracing to `SPEC.md`. They cover **Milestone 0 + Phase 1** only. No step definitions or app code may
exist yet — degrade gracefully.

## Steps

1. **Detect the runner.** Check `package.json` for a `cucumber-js` dependency / a `test:features`
   script, and for a `cucumber.js`/`cucumber.json` config.

2. **If Cucumber-js is set up**, run the requested tag (default order: `@milestone0` first, the
   de-risking spike, then `@phase1`, `@security`, `@agent`, `@history`):
   - `npx cucumber-js --tags @milestone0`
   - or the project's `npm run test:features -- --tags <tag>` if defined.
   Report pass/fail per scenario; on failure show the failing step and the smallest relevant output.

3. **If no runner exists yet** (the common case now), do a **structure dry-run**: parse every
   `features/*.feature` with a Gherkin parser (e.g. `npx @cucumber/gherkin-utils` or a tiny
   `@cucumber/gherkin` script) and report any files that fail to parse. Do **not** scaffold a runner
   or step definitions unless the user asks — this skill validates specs, it doesn't build the harness.

4. **Keep specs and SPEC in sync.** If a scenario contradicts a locked decision in `SPEC.md`, flag it
   rather than silently "fixing" either side.

## Notes
- `@milestone0` is currently only `agent-block-editing.feature` — the core bet. Run it first.
- CI must stay deterministic: the agent loop runs against a **mocked ModelGateway** (SPEC §14). Do not
  wire live-model calls into the `@phase1`/CI feature run.
