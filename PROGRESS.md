# Kortex — Build Progress

Status of the behavioral features (`features/*.feature`) and SPEC phases. Updated whenever a feature
is completed. Legend: ✅ done · 🟡 partial · ⬜ todo.

_Last updated: 2026-07-03_ · **9 features done + web shell/editor/tree** — Milestone 0 de-risked ✅ (authentication, secret-encryption, model-gateway, agent-block-editing) + page-tree backend + master-agent-chat (WS interrupt + live confirmation-gating) + prompt-injection-guardrails + page-revisions + onboarding (backend + live-repaint screens) + `web/` app (connect gate, theme system, onboarding UI, master-chat surface, **BlockNote editor + page tree + trash/restore**)

## Milestone 0 — de-risk the core bet (SPEC §12)
| Status | Feature | Notes |
|---|---|---|
| ✅ | `agent-block-editing` | **Core bet de-risked.** ID-annotated outline, discover-before-edit guardrail (read-scoped per turn), ID-anchored insert/update/delete/move, transactional batch apply + single `PageRevision(author:agent)`, section lock + interrupt. Proven end-to-end through the gateway with a mocked model. |

## Phase 1 — MVP
| Status | Feature | Notes |
|---|---|---|
| ✅ | `secret-encryption` | HKDF + AES-256-GCM crypto, master-key loading, encrypted `secretRepo` (store/get/list-masked/rotate) + masked `GET`/`POST /secrets` API. Plaintext never hits the DB or the wire. |
| ✅ | `authentication` | Single-user bearer token on REST + WS. Token gen + SHA-256 hashed storage, global Fastify guard, WS handshake auth, localhost-by-default. 46 tests. |
| ✅ | `model-gateway` | Provider-abstracted `ModelGateway`: streaming tool-calling loop, capability-flag gating, per-turn `UsageRecord` logging, decrypted-key safety, mockable for CI. Real `OpenRouterProvider` + SSE decoder (live call manual-only). |
| ✅ | `master-agent-chat` | **Complete.** One orchestrator swaps config+toolset: master answers directly or routes to a page agent via the `route_to_page` handoff tool (nested edit loop). `ChatSession`/`Message` persistence (user+assistant, attributed per turn), least-privilege `allowedTools` enforced at call time, untrusted page outline embedded as delimited data, usage tagged (`"master"` sentinel / page profile). `POST /chat`, `GET /agent-label`, WS `/agent-stream` streaming. Reactive-only (no turn runs off a request). **Interrupt-over-WS**: `AbortSignal` threaded `handleUserMessage → runTurn → provider.streamChat`; an `interrupt` frame halts the loop at the next boundary (no tool starts after abort), releases the `EditController` lock, and still persists the partial reply + audit (apply is atomic → no partial doc state). **Live confirmation-gating**: a destructive proposal streams a `confirmation_requested` event; a `confirm` frame runs `executeDestructive` and streams `confirmation_resolved` via the shared `resolveConfirmation` (also backs `POST /confirmations/:id`). |
| 🟡 | `page-tree` | **Backend done.** `AgentProfile` entity + migration; `pageRepo` tree ops (nested `listTree`, `updatePage`, `movePage` w/ cycle guard, subtree `softDeletePage`); `agentProfileRepo`; ownership service (`createSubpage` → ownership question; `resolveOwnership` keep-parent / spawn-profile); real `/pages` REST (GET tree · POST create/subpage · PATCH · move · DELETE-to-trash · ownership). Live "agent asks the ownership question" in chat defers to `master-agent-chat`. |
| ✅ | `page-revisions` | **Reverse diffs live.** `PageRevision.diff` now stores an RFC-6902 reverse JSON-patch (via `rfc6902`); `commitEdit` is the single write path for agent + user edits. `reconstructVersion` walks diffs backward from the live head, `undo` pops the newest, `pruneRevisions(30d)` drops the oldest tail (one-shot on startup — no scheduler). Trash: `listTrash` + `restorePage` (subtree, content intact). Routes: `PUT /pages/:id/content`, `GET …/revisions`, `GET …/versions/:n`, `POST …/undo`, `GET /trash`, `POST …/restore`. No schema change. |
| ✅ | `prompt-injection-guardrails` | **Posture complete.** Confirmation-gated destructive tools (`delete_page`/`bulk_delete`/`large_move`): model proposes → persisted `PendingAction` → user commits via `POST /confirmations/:id` (confirm executes soft-delete/move once, decline discards, 409 on re-resolve). Least-privilege enforced at call time (ungranted tool refused citing `allowedTools`), untrusted page content delimited as `<page_outline untrusted-data>`, tool-call audit trail on `Message.toolCalls`. Import preview-before-commit defers to Phase 2. |
| ✅ | `onboarding` | **Complete (backend + screens).** Backend: palette registry (4 SPEC §9 themes graphite/paper/forest/sunset as `:root` CSS-variable token sets) + workspace accessors + routes (`GET /onboarding/status`, `GET /onboarding/palettes`, `PATCH /workspace`, `POST /onboarding/model`, `POST /onboarding/complete`). Frontend: three-step flow (palette → model → done) with the **live-repaint signature** (picking a palette repaints the whole chrome), token-display + Android note. Driven live in Chrome end-to-end. Token stays boot-provisioned (operator copies from console). |
| 🟡 | Web app | **Shell + theme + editor + tree landed** (new `web/` sibling: Vite + React 18 + Tailwind, self-hosted Space Grotesk/Hanken Grotesk/JetBrains Mono, TanStack Query, Zustand). Connect gate, palette theme provider (`:root` tokens), onboarding flow, master-agent command surface (`POST /chat`). **BlockNote editor**: palette-themed, autosave (`PUT …/content`), with a lossless `blocks.ts` adapter mapping BlockNote↔the backend's simplified `Doc` via a `props` stash (agent `text` stays authoritative). **Page tree**: create page/subpage, inline rename, delete-to-trash, drag reparent/reorder (cycle-guarded), ownership prompt; **trash panel** + restore. All driven live in Chrome (create→edit→reload-fidelity→subpage→rename→trash→restore). Two bugs found+fixed live: body-less requests sent `Content-Type: application/json` (Fastify 400) and the Vite dev proxy missed `/trash`. **Pending:** WS streaming/interrupt UI, revision-history UI, dashboard, tables. |

## Later phases
| Status | Area | Notes |
|---|---|---|
| ✅ | Phase 1.5 — Dashboard | **Done.** `GET /usage` + `summarizeUsage` (totals · byDay · byModel · **byAgent**, all range-filterable via `?range=7d\|30d\|all`); Dashboard screen with model control, **OpenRouter key rotation** (`PUT /model-key`), totals cards, inline-SVG spend chart, per-model + **per-agent** breakdowns, and a 7d/30d/All range selector. Acceptance spec `features/dashboard.feature` (`@phase1_5`) bound to the Cucumber harness. |
| ⬜ | Phase 2 | Per-page agent profiles, Notion import, structured tables/DBs. |
| ⬜ | Phase 3 | Voice (STT/TTS), Android via Capacitor. |
| ⬜ | Phase 4 | Offline/CRDT sync, direct providers/Ollama, proactive agents. |

## Foundations (cross-cutting)
| Status | Item | Notes |
|---|---|---|
| ✅ | Backend toolchain | `server/` — TypeScript + Vitest (strict). |
| ✅ | Prisma + SQLite | Schema (Workspace, Secret, UsageRecord, Page, PageRevision, AgentProfile, ChatSession, Message, PendingAction), committed migrations, singleton client. More entities land with their slices. |
| ✅ | Fastify + WebSocket | `buildServer()` with global auth guard + guarded stub routes; `injectWS`-tested handshake. |
| 🟡 | Cucumber-js runner | Bound: `authentication`, `agent-block-editing`, `dashboard` (25 scenarios, 24 passed + 1 UI-only pending). Remaining `.feature`s Vitest-first for now. |
