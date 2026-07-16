# Changelog

All notable changes to Kortex are documented here (auto-appended by the `changelog` hook, SPEC §10).
Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]
- 2026-07-16 — changed `web/src/screens/AgentChatPanel.test.tsx`
- 2026-07-16 — changed `web/src/screens/AgentChatPanel.tsx`
- 2026-07-16 — changed `web/src/lib/useSpeech.test.ts`
- 2026-07-16 — changed `web/src/lib/useSpeech.ts`
- 2026-07-13 — changed `web/src/screens/GymRoutineBlock.test.tsx`
- 2026-07-13 — changed `web/src/lib/blocks.test.ts`
- 2026-07-13 — changed `web/src/lib/blocks.ts`
- 2026-07-13 — changed `web/src/screens/PageEditor.tsx`
- 2026-07-13 — changed `web/src/screens/GymRoutineBlock.tsx`
- 2026-07-12 — changed `CLAUDE.md`
- 2026-07-12 — changed `server/package.json`
- 2026-07-12 — changed `server/.gitignore`
- 2026-07-12 — changed `server/prisma/seed.ts`
- 2026-07-10 — changed `server/src/agent/orchestrator.test.ts`
- 2026-07-10 — changed `server/src/agent/editController.test.ts`
- 2026-07-10 — changed `server/src/agent/editController.ts`
- 2026-07-10 — changed `CLAUDE.md`
- 2026-07-10 — changed `web/src/screens/WidgetsPanel.test.tsx`
- 2026-07-10 — changed `web/src/screens/WidgetsPanel.tsx`
- 2026-07-10 — changed `server/src/doc/document.ts`
- 2026-07-10 — changed `server/src/agent/toolRunner.test.ts`
- 2026-07-10 — changed `server/src/agent/toolRunner.ts`
- 2026-07-10 — changed `server/package.json`
- 2026-07-10 — changed `server/scripts/rotateKey.mjs`

### 2026-07-10 — agents can author empty pages · turns always terminate · backup model · slash commands

**The bug behind the bug (§7.2).** An agent could not write into an *empty* page: `insert_block` and
`create_table` both required an `anchorId` naming an existing block, and a fresh page has none. Asking a
new subpage's agent for a table produced `anchor block "…" not found`, forever. `anchorId` is now
nullable on both ops (`null` = document root: `after` appends, `before` prepends). The
discover-before-edit guardrail is untouched — `update`/`delete`/`move` still require a `read_block` this
turn, and `move_block` still requires a real anchor.

**Turns can no longer hang silently (§7.2).** `MAX_TOOL_ITERATIONS` 8 → 16; a 180s wall-clock cap now
rejects the turn (distinct from a user interrupt, which stays clean); `TurnResult.warnings` finally
reach `HandleResult` instead of being dropped, so loop exhaustion is reported rather than mimed as a
truncated reply; a new `tool_result` stream event surfaces per-tool success/failure, so a model can no
longer claim "done!" over a tool that errored; and a `runTurn` throw now persists an assistant message
instead of leaving a dangling user turn in the session.

**Session context survives failure (§6).** The orchestrator emits a `session` event *before* the first
model call, so the client stores the session id even when the turn errors — previously the id only
arrived on the terminal `reply`, so any failed turn silently orphaned the conversation and the next
message opened a blank session. `GET /chat/sessions/:id/messages` rehydrates the visible transcript on
mount.

**Subpages are visible (§8.3).** The page-agent chat now refreshes the sidebar on `page_created` (only
the Home chat did). `create_subpage` additionally appends a `pageLink` block to the parent's body, and a
new "New subpage" slash-menu item in the editor does the same thing by hand.

**Backup model (§8.4).** `Workspace.fallbackModel` + a dashboard control. On a retryable provider
failure (network/stall, 408, 429, 404, 5xx) the gateway emits `model_fallback` and stickily swaps models
for the rest of the turn. `400`/`401`/`402` propagate — a bad request, bad key, or empty balance fails
identically on the backup.

**Chat slash commands.** `/clear`, `/compact`, `/help` are handled entirely client-side and never reach
the model. `/compact` (`POST /chat/sessions/:id/compact`) summarizes the transcript with a **tool-free**
turn and continues in a fresh session seeded with the recap; the original session is retained.

server 305 tests · web 74 tests · `@milestone0` 24/25 (1 pre-existing pending).

- 2026-07-10 — changed `server/prisma/schema.prisma` (+ migration `workspace_fallback_model`)
- 2026-07-10 — added `server/src/agent/compact.ts`, `web/src/screens/PageLinkBlock.tsx`
- 2026-07-10 — changed `server/src/agent/{orchestrator,agentConfig,toolRunner,editController}.ts`
- 2026-07-10 — changed `server/src/gateway/{modelGateway,openRouterProvider,types}.ts`
- 2026-07-10 — changed `server/src/doc/{document,types}.ts`, `server/src/server.ts`
- 2026-07-10 — changed `web/src/lib/{useAgentChat,agentStream,api,blocks,queries}.ts`
- 2026-07-10 — changed `web/src/screens/{PageEditor,Shell,Dashboard,AgentChatPanel}.tsx`, `web/src/ui.tsx`
- 2026-07-10 — changed `server/src/gateway/openRouterProvider.ts`
- 2026-07-10 — changed `web/src/screens/Shell.tsx`
- 2026-07-10 — changed `web/src/lib/useAgentChat.ts`
- 2026-07-10 — changed `web/src/lib/agentStream.ts`
- 2026-07-10 — changed `server/src/agent/orchestrator.ts`
- 2026-07-10 — changed `server/src/agent/agentConfig.ts`
- 2026-07-08 — changed `web/src/screens/PageEditor.tsx`
- 2026-07-08 — changed `web/src/lib/blocks.ts`
- 2026-07-08 — changed `server/src/agent/toolRunner.ts`
- 2026-07-08 — changed `server/src/agent/editController.ts`
- 2026-07-08 — changed `server/src/doc/document.ts`
- 2026-07-08 — changed `server/src/doc/types.ts`
- 2026-07-08 — changed `features/per-page-agent-profiles.feature`
- 2026-07-08 — changed `web/src/screens/AgentManager.test.tsx`
- 2026-07-08 — changed `server/src/agent/agentConfig.test.ts`
- 2026-07-08 — changed `server/src/agents.routes.test.ts`
- 2026-07-08 — changed `server/src/agentProfileRepo.test.ts`
- 2026-07-08 — changed `web/src/screens/Dashboard.tsx`
- 2026-07-08 — changed `web/src/screens/Shell.tsx`
- 2026-07-08 — changed `web/src/screens/AgentManager.tsx`
- 2026-07-08 — changed `server/prisma/schema.prisma`
- 2026-07-08 — ✅ **Phase 1.5 — Dashboard v1 complete** (SPEC §8.4, §12, §13). Closed the remaining §8.4 dashboard gaps on top of the shipped usage view. **Key rotation**: `PUT /model-key` re-encrypts a fresh OpenRouter key (`storeSecret(OPENROUTER_SECRET…)`) and returns the masked onboarding status — plaintext never echoed — surfaced as a dashboard key card (password field) so the key is replaceable after onboarding, not only during it. **Per-agent spend**: `summarizeUsage` now folds a `byAgent` breakdown alongside `byModel`/`byDay`, resolving labels (`"master"` sentinel → "master agent", profile id → `AgentProfile.name` via one batched `findMany`, else "unknown"), rendered as a "By agent" section. **Date-range filter**: `summarizeUsage({ since })` + `GET /usage?range=7d|30d|all` (unknown range → 400) drive a 7d/30d/All segmented control keyed as `["usage", range]`. **Acceptance spec**: `features/dashboard.feature` (`@phase1_5`) — key rotation, recorded-turn spend surfacing, range narrowing — bound in `server/features/steps/dashboard.steps.ts` and registered in `cucumber.mjs`. server: typecheck clean, 186 tests; web: typecheck clean, 33 tests, build clean; features: 25 scenarios (24 passed + 1 pre-existing UI-only pending).
- 2026-07-07 — changed `web/src/screens/Dashboard.test.tsx`
- 2026-07-07 — changed `web/src/screens/Shell.tsx`
- 2026-07-07 — changed `web/src/screens/Dashboard.tsx`
- 2026-07-07 — changed `web/src/lib/queries.ts`
- 2026-07-07 — changed `web/src/lib/api.ts`
- 2026-07-07 — changed `server/src/usageRepo.test.ts`
- 2026-07-07 — changed `server/src/server.ts`
- 2026-07-07 — changed `server/src/usageRepo.ts`
- 2026-07-06 — 🤝 Per-page agent assistant + revision-history UI + Cucumber harness (SPEC §6, §7.2, §8.2, §12.4, §14) — closes the last Phase-1 MVP frontend gaps. **Revision-history UI**: a `RevisionHistory` drawer on the editor lists edits newest-first (author + one-line summary), undoes the last edit (`POST /pages/:id/undo`), and previews/restores any earlier version by reconstructing it from the reverse-diff chain (`GET /pages/:id/versions/:stepsBack`) and re-saving — history is never rewritten. **Per-page assistant**: `useAgentChat` now takes `{ pageId, initialAgent, onTurnComplete }`, so the extracted, reusable `AgentChatPanel` (factored out of Home's chat with no behaviour change) can be mounted as an editor-side drawer bound to the open page — the turn routes to that page's agent over the existing WS, and on the terminal `reply` the editor reloads so the agent's committed block edits appear live. **Cucumber-js runner**: a real harness (`cucumber.mjs`, `scripts/runFeatures.mjs`, `features/steps/`) boots the Fastify app with the `MockProvider` against a dedicated `features.db`; `authentication.feature` and `agent-block-editing.feature` are bound to executable steps reusing `buildServer`/`app.inject` and the internal `EditController` API (`npm run test:features` → 22 scenarios, 21 passed + 1 UI-only pending). Vitest paths untouched (server 178 + web 27 still green, both typecheck clean).
- 2026-07-03 — 📝 Web BlockNote editor + page tree (SPEC §6, §8.3). Added `@blocknote/core|react|mantine` (pinned Mantine 8 for React 18) and a lossless `web/src/lib/blocks.ts` adapter mapping BlockNote blocks ↔ the backend's simplified `Doc`: plaintext to `text` (the agent outline), the native block stashed under `props` (`bnType`/`bnProps`/`inline`) for full round-trip, with `text` staying authoritative when an agent edit diverges. New **`PageEditor`** (palette-themed via a `var(--color-*)` BlockNote theme, debounced autosave to `PUT /pages/:id/content`, inline title rename), **`PageTree`** sidebar (create page/subpage, inline rename, delete-to-trash, HTML5 drag reparent/reorder with client+server cycle guards, ownership prompt), and **`TrashPanel`** (list + restore); `Shell` now routes Home/editor/trash off tree selection. Two bugs found+fixed during live Chrome verification: the API client sent `Content-Type: application/json` on body-less requests (Fastify 400 on DELETE/complete/restore), and the Vite dev proxy was missing `/trash`. web: typecheck clean, +8 tests (11 total), build clean; verified end-to-end in Chrome (create → edit heading+bold → reload keeps formatting → subpage → rename → trash → restore). No backend change.
- 2026-07-03 — 🎨 Web app shell + onboarding screens (SPEC §8.1, §8.2, §9). New standalone `web/` package (Vite + React 18 + Tailwind, self-hosted Space Grotesk / Hanken Grotesk / JetBrains Mono, TanStack Query, Zustand token store). Token-paste **connect gate**, a **theme provider** that fetches `/onboarding/palettes` and applies the tokens at `:root`, the three-step **onboarding flow** whose signature move repaints the whole chrome live as you pick a palette, and the **workspace shell** with the master-agent **command surface** wired to `POST /chat` (real reply + directional error paths). Design led by the `frontend-design` skill: mono reserved for machine-identity (agent tags, model ids, token, kbd hints). Also **redesigned the four palettes** with intentional ramps and fixed Paper's terracotta cliché (→ deep aubergine). Verified end-to-end by driving the full flow in Chrome. web: typecheck clean + 3 tests; server suite unchanged (178).
- 2026-07-03 — 🟡 `onboarding.feature` backend (SPEC §8.1, §9). Palette registry (graphite/paper/forest/sunset as `:root` CSS-variable token sets) + workspace onboarding accessors (`getWorkspace`/`updateWorkspace`/`completeOnboarding`/`getOnboardingStatus`) and routes: `GET /onboarding/status`, `GET /onboarding/palettes`, `PATCH /workspace` (validated paletteId), `POST /onboarding/model` (encrypts the OpenRouter key + sets `defaultModel`), `POST /onboarding/complete` (gated on palette+model+key → flips `onboarded`). Token stays boot-provisioned. No schema change (Workspace columns already migrated). +10 tests (178 total), typecheck clean; verified live via curl. Onboarding **screens** defer to the app-shell slice.
- 2026-07-03 — ✅ `master-agent-chat.feature` complete — closed the two deferred slices (SPEC §7.2, §11.2). **Interrupt-over-WS**: `AbortSignal` threaded `handleUserMessage → runTurn → provider.streamChat`; an `interrupt` frame halts the tool loop at the next boundary (no tool starts after abort), releases the `EditController` lock, and still persists the partial reply + audit (apply is atomic → no partial doc state). **Live confirmation-gating**: a destructive proposal streams a `confirmation_requested` event; a `confirm` frame runs `executeDestructive` and streams `confirmation_resolved`, via a shared `resolveConfirmation` that also backs `POST /confirmations/:id`. +7 tests (168 total), typecheck clean, no schema change.
- 2026-07-03 — changed `server/prisma/schema.prisma`
- 2026-07-03 — ✅ `agent-block-editing.feature` — **Milestone 0 de-risked** (SPEC §7.2, §12). Pure ID-anchored document ops (outline/read/insert/update/delete/move over a BlockNote-shaped doc), the `EditController` (discover-before-edit guardrail scoped per turn, transactional batch apply writing one `PageRevision(author:agent)`, section lock + interrupt), new `Page`/`PageRevision` models + migration, and a gateway↔tools adapter. Proven end-to-end through the ModelGateway with a mocked model + a fixture-based go/no-go smoke (correct-block targeting among near-duplicates, unread-edit rejection, atomic apply). +25 tests (91 total), typecheck clean.
- 2026-07-03 — ✅ `model-gateway.feature` (SPEC §5.1, §6, §14). Provider-abstracted `ModelGateway` with a streaming tool-calling loop, per-model capability-flag gating, per-turn `UsageRecord` accounting (new Prisma model + migration), decrypted-key safety (never logged/returned), and full mockability for deterministic CI. Added the real `OpenRouterProvider` + a unit-tested SSE decoder (live network call kept manual, out of CI). +12 tests (66 total), typecheck clean.
- 2026-07-03 — ✅ `secret-encryption.feature` complete (SPEC §11.1). Added `secretRepo` (encrypted store/get, `listSecretsMasked`, `rotateMasterKey`) over the `Secret` model, and masked `GET`/`POST /secrets` API behind the auth guard; `buildServer` now takes the master key. Plaintext never reaches the DB or a client. +10 tests (56 total), typecheck clean.
- 2026-07-03 — ✅ `authentication.feature` (SPEC §11.3) + backend foundation. Prisma+SQLite (Workspace, Secret; committed `init` migration), Fastify + `@fastify/websocket` server with a global single-user-token guard, token module (generate/SHA-256 hash/timing-safe verify), localhost-by-default config, and `index.ts` entrypoint (validates master key, prints the access token once). 46 tests (unit + Fastify inject/injectWS + Prisma integration), typecheck clean. Added `PROGRESS.md` feature tracker.
- 2026-07-02 — TDD slice 1 (SPEC §11.1): backend toolchain (`server/`: TypeScript + Vitest, strict) and the encrypted secret store — `secretCrypto.ts` (HKDF-SHA256 → AES-256-GCM encrypt/decrypt/re-encrypt/mask) and `masterKey.ts` (`KORTEX_MASTER_KEY` loading: prod-refuses / dev-ephemeral-warns). 23 tests, written test-first.
- 2026-07-02 — set up the Claude Code environment: `CLAUDE.md`, `.claude/settings.json` (hooks + permissions), auto-docs/`db push`-guard/format hooks, and `/features` + `/spike` project skills.
