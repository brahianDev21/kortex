# Kortex — Build Progress

Status of the behavioral features (`features/*.feature`) and SPEC phases. Updated whenever a feature
is completed. Legend: ✅ done · 🟡 partial · ⬜ todo.

_Last updated: 2026-07-03_ · **5 features done** — Milestone 0 de-risked ✅ (authentication, secret-encryption, model-gateway, agent-block-editing) + page-tree backend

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
| ⬜ | `master-agent-chat` | Answer/route, reactive-only, agent labeling. Not started. |
| 🟡 | `page-tree` | **Backend done.** `AgentProfile` entity + migration; `pageRepo` tree ops (nested `listTree`, `updatePage`, `movePage` w/ cycle guard, subtree `softDeletePage`); `agentProfileRepo`; ownership service (`createSubpage` → ownership question; `resolveOwnership` keep-parent / spawn-profile); real `/pages` REST (GET tree · POST create/subpage · PATCH · move · DELETE-to-trash · ownership). Live "agent asks the ownership question" in chat defers to `master-agent-chat`. |
| ⬜ | `page-revisions` | Reverse-diff history, undo, 30-day prune, trash. Not started. |
| ⬜ | `prompt-injection-guardrails` | Confirmation-gated destructive tools, least-privilege, untrusted-as-data. Not started. |
| ⬜ | `onboarding` | Palette picker, connect model, generate token. Not started. |
| ⬜ | Web app | React + BlockNote editor, theming, revision/trash UI. No frontend yet. |

## Later phases
| Status | Area | Notes |
|---|---|---|
| ⬜ | Phase 1.5 — Dashboard | Connect key, choose model, usage/spend charts. |
| ⬜ | Phase 2 | Per-page agent profiles, Notion import, structured tables/DBs. |
| ⬜ | Phase 3 | Voice (STT/TTS), Android via Capacitor. |
| ⬜ | Phase 4 | Offline/CRDT sync, direct providers/Ollama, proactive agents. |

## Foundations (cross-cutting)
| Status | Item | Notes |
|---|---|---|
| ✅ | Backend toolchain | `server/` — TypeScript + Vitest (strict). |
| ✅ | Prisma + SQLite | Schema (Workspace, Secret, UsageRecord, Page, PageRevision, AgentProfile), committed migrations, singleton client. More entities land with their slices. |
| ✅ | Fastify + WebSocket | `buildServer()` with global auth guard + guarded stub routes; `injectWS`-tested handshake. |
| ⬜ | Cucumber-js runner | Bind `.feature` scenarios (Vitest-first for now). |
