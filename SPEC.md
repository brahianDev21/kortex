# Kortex — Product & Technical Specification

> An open-source, AI-native, block-based workspace.
> **"A Notion you can talk to, that builds itself."**

**Status:** Draft v0.2 · **Last updated:** 2026-07-02 · **License:** AGPL-3.0-or-later (locked)

> **Changelog v0.1 → v0.2:** repositioned "local-first" → "self-hosted"; promoted **auth** and
> **secret encryption** from open questions to locked Phase 1 decisions; added the **block-editing
> contract** (§7.2) and a **Milestone 0** spike; added a **security model** (§12) covering key
> derivation and prompt injection; added **page history / trash** and **migration discipline** to the
> data model; locked the **AGPL** license; added **Model Gateway capability flags**.

---

## 1. Context & Problem

Notion is a beloved, widely-used app, but it has real friction:

- Building a **well-structured, good-looking page** takes time and know-how.
- **Databases are intimidating** if you don't already understand them.
- Notion's own **AI is expensive and closed**.

The result is that most people either underuse Notion or spend hours fighting layout and database
setup instead of doing the actual work.

## 2. Solution

**Kortex** inverts the model: instead of the user learning to build pages, **AI agents build and
maintain the pages for the user**.

Each area of a person's workspace ("Finance", "Tasks", "Projects") is driven by an agent with its
own **rules, skills, and context** — all editable from a **dashboard** instead of buried in code.
Users **bring their own model/API keys** (via OpenRouter), so cost stays under their control, and
the whole thing is **open source** and **self-hostable**.

**Target experience:** a person opens the app, picks a color palette, and just *talks* — "track my
monthly budget" — and a structured, editable, good-looking page appears, owned by an agent that
keeps it up to date.

> **Reactive, not proactive (v1):** agents act **only in response to a user request**. Kortex never
> spends the user's tokens on background/scheduled LLM calls in v1. "Keeps it up to date" means *the
> agent maintains the page whenever you ask it to* — not autonomous polling. Proactive/scheduled
> agents are a deliberate later-phase question (§11), because they imply spend the user did not
> initiate.

## 3. Goals & Non-Goals

### Goals
- AI-native, block-based editing with a **better design** than Notion.
- **Bring-your-own-model**: user connects and configures the model(s) their app runs on.
- **Per-area autonomous agents** whose behavior is editable from a UI, not code.
- **Open source** and **self-hostable**; the user runs their own backend and holds their own keys.
- Runs on **web** and **Android** from essentially one codebase.
- Voice interaction, Notion import, and first-run theming.

### Non-Goals (for now)
- Real-time multi-user collaboration (deferred to a later phase).
- Offline editing / conflict-free sync (deferred; v1 clients are **online to their own backend**).
- Being a full OpenRouter replacement / billing gateway (we *use* OpenRouter).
- Rebuilding a block editor from scratch (we adopt an existing open-source one).
- iOS app (Android first; the architecture keeps iOS possible later).
- Multi-tenant / multi-user accounts (v1 is **single-user per backend**).

## 4. Key Decisions (locked during design debate)

| Area | Decision | Rationale |
|---|---|---|
| **Deployment** | **Self-hosted.** The user runs their own backend (localhost or their VPS). | Keys stay on the user's own trusted server; near-zero hosting cost; ideal for open source. |
| **Positioning** | "**Self-hosted & private**," *not* "local-first." v1 clients are online to their own backend. | Avoids promising an offline story we don't ship in v1; keeps the honest multi-device design. |
| **Block editor** | Adopt **BlockNote** (MIT, React, ProseMirror-based). Do **not** build from scratch. | A real, polished block document model agents can manipulate; saves thousands of hours. |
| **Agent–document edits** | **ID-anchored block operations** applied as a single transaction; **agent has edit priority**, section is locked while it works, user can interrupt via chat (§7.2). | Reliable agent edits without CRDT; deterministic apply; no index drift. |
| **Agent model** | **Master orchestrator + per-page agent profiles** (config + tools loaded on demand). | Same UX of "the finance agent" without always-running processes; cheaper and simpler. |
| **Model routing** | **OpenRouter for v1**, behind a thin provider abstraction with **per-model capability flags**. | OpenRouter already is the "openrouter-like dashboard"; capability flags stop weak models breaking the tool loop. |
| **Auth** | **Single-user bearer token**, generated at setup, sent by web + Android on every request/WS. | Smallest safe design for a networked self-hosted backend; not deferrable once Android talks over the network. |
| **Secrets** | **`KORTEX_MASTER_KEY`** (operator-set env) → HKDF → **AES-256-GCM** per secret. Master key never in DB (§12.1). | Real encryption at rest for a headless server; no interactive prompt; honest threat model. |
| **Page history** | **`PageRevision`** stored as **reverse diffs** anchored on the live `Page.content`, **time-based retention (30 days)** + **soft-delete/trash** on pages. | Agents rewrite user documents; undo and "what did the agent change?" are essential. Reverse diffs let 30-day pruning drop the oldest tail without ever breaking the reconstruction chain. |
| **Migrations** | **Prisma Migrate**, committed migration files, `migrate deploy` runs on server start. | Safe upgrades for self-hosters; no `db push` in production. |
| **Tech stack** | React + BlockNote frontend; **Node self-hosted backend**; **SQLite via Prisma**; TypeScript end-to-end. | One language, huge ecosystem, easy for contributors. |
| **Android** | **Capacitor WebView wrapper** around the same web UI (~90% code reuse). | Avoids maintaining a second, native block editor; native mic/file/notifications. |
| **Data / multi-device** | **Self-hosted backend + REST/WebSocket API.** Web + Android are clients of one server. | Smallest reliable multi-device story; offline sync deferred. |
| **MVP scope** | Editor + master agent + dashboard, preceded by a **document-editing spike** (Milestone 0). | Ship something usable fast, but de-risk the core bet first. |
| **License** | **AGPL-3.0-or-later** (locked). | Best protection for an open-source, potentially SaaS-able product; constrains dependency choices, so lock it early. |
| **Auto-docs** | A hook that appends change summaries to a `CHANGELOG`. | Development requirement: every change gets documented. |

**Name:** **Kortex** (working title). Alternatives considered: Nota, Loom, Muse, Cerebro.

## 5. Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│  CLIENTS (same React + BlockNote codebase)                    │
│   • Web (browser)                                             │
│   • Android (Capacitor WebView shell → native mic/file/notif) │
│   Auth: single-user bearer token on every REST/WS request     │
└───────────────┬─────────────────────────────────────────────┘
                │  REST + WebSocket (JSON), token-authenticated
┌───────────────▼─────────────────────────────────────────────┐
│  SELF-HOSTED BACKEND (Node / TypeScript)                      │
│   • Auth guard (single-user token)                            │
│   • API layer (pages, blocks, revisions, agents, chat, usage) │
│   • Agent Orchestrator (master + per-page profiles)           │
│   • Tool registry (block ops, tables, toggles, DB queries)    │
│   • Model Gateway  → OpenRouter (provider-abstracted, caps)   │
│   • Import pipeline (Notion md/pdf/zip → blocks)              │
│   • Storage: SQLite (Prisma)  +  secrets (AES-256-GCM)        │
└──────────────────────────────────────────────────────────────┘
```

**Why a backend even though it's self-hosted:** the phone and the desktop must see the same
workspace, and agent orchestration / the API key must live somewhere trusted. That "somewhere" is
the **user's own** server (localhost or their VPS) — so it stays private while still enabling
multi-device. This is the smallest reliable multi-device design.

### 5.1 Proposed stack

- **Frontend:** React 18 + Vite (or Next.js), **BlockNote** editor, TanStack Query, Zustand/Jotai
  for UI state, Tailwind + CSS variables for theming (the palette system).
- **Backend:** Node + Fastify (or Next.js API routes), **Prisma + SQLite**, WebSocket for live
  chat/agent streaming.
- **AI:** OpenRouter API behind a `ModelGateway` interface; streaming responses; tool-calling loop;
  per-model capability flags (tools? streaming tool calls? JSON mode?).
- **Android:** Capacitor 6 wrapping the web build; plugins for filesystem, mic/speech, push.
- **Voice:** Web Speech API where available; server-side STT/TTS via a configurable provider fallback.

## 6. Data Model (initial)

| Entity | Fields (essentials) | Notes |
|---|---|---|
| **Workspace** | `id, name, paletteId, onboarded, defaultModel` | Global settings + onboarding state. |
| **Page** | `id, parentId?, title, icon?, agentProfileId?, order, content, deletedAt?` | Tree via `parentId`. `content` = BlockNote document JSON. `deletedAt` = soft-delete/trash. |
| **PageRevision** | `id, pageId, diff, author('user'|'agent'), agentProfileId?, summary?, createdAt` | **Reverse diff**: the patch that steps `Page.content` *backward* one version. Reconstruct version X by applying reverse diffs from the live `content` backward. Retained **30 days**, then pruned from the oldest tail. Powers undo and agent-change review. |
| **AgentProfile** | `id, name, role, rules(md), skills(json), context(md), allowedTools(json), model?, temperature, isMaster` | The "`.AGENTS` folder, but in the DB and editable in the dashboard." `allowedTools` is the least-privilege list (§12.2). |
| **ChatSession** | `id, pageId?, agentProfileId, title?` | Per-page + a global master session. |
| **Message** | `id, sessionId, role, content, toolCalls?, toolCallId?, tokensIn?, tokensOut?, costUsd?` | Chat history + tool calls + token/cost accounting; also the tool-call **audit trail**. |
| **UsageRecord** | `id, model, agentProfileId?, tokensIn, tokensOut, costUsd, createdAt` | Powers the spend dashboard. |
| **Secret** | `name, ciphertext, iv, authTag` | AES-256-GCM. Decryption key derived from `KORTEX_MASTER_KEY`, **not stored** (§12.1). Never returned to client in plaintext. |

> **Block storage:** start with per-page BlockNote JSON. Normalize into individual `Block` rows
> only if agent-granular edits or conflict handling demand it.
>
> **Revision storage (reverse diffs):** the live full document is always `Page.content`. Each
> `PageRevision.diff` is the reverse patch to reconstruct the *previous* state from the newer one, so
> reconstruction always walks backward from the live head — no separate full-snapshot anchor is
> needed and no chain breaks. A background job prunes revisions older than **30 days** (dropping the
> oldest tail only). Requires a chosen ProseMirror-JSON diff/patch approach; trade accepted:
> more code than snapshots, and history beyond 30 days is not retained.

### 6.1 Migration discipline
- **Prisma Migrate** is the source of truth. Every schema change ships a **committed migration file**.
- The server runs **`prisma migrate deploy`** on startup so self-hosters upgrade safely on pull.
- **No `prisma db push`** against a real/production database. A `seed` script provisions defaults
  (default palettes, the master `AgentProfile`).

## 7. Agent System

- **Master agent** (global, on the main page): answers general questions and **routes/invokes page
  agents**.
- **Per-page agent profile:** when the user opens "Finance", the orchestrator loads that page's
  `AgentProfile` (rules + skills + context + allowed tools) into the system prompt. UX-wise it *is*
  "the finance agent"; engineering-wise it's one orchestrator with a swapped configuration + toolset.
- **Subpage rule:** when a user asks to create a subpage, the current page agent **asks** whether it
  should own the subpage too, or **spawn a new profile** for it.
- **Editable from the dashboard:** rules, skills, context, allowed tools, model, temperature — no
  code. Guardrail: only the prompt/config surface is editable, not code-level behavior.

### 7.1 Tool registry (pre-designed tools the model composes freely)

- **Read/discover:** `read_block(id)` returns a block/section's **full real content** (the
  "zoom in" step required before editing it — see §7.2).
- **Block ops:** insert / update / delete / move blocks, headings, toggles, callouts, dividers.
- **Structured:** create table, add row/column, create a simple database/view, checkbox lists.
- **Page ops:** create page/subpage, set icon, link pages.
- **Query:** read/filter a page's table data (feeds the customizable "main view" widgets).

The model has freedom to arrange these into whatever structure it wants — **tools are primitives,
not templates**. Destructive tools (delete/bulk-move) are **confirmation-gated** (§12.2).

### 7.2 Agent–document editing contract (core technical bet — de-risk first)

This is the riskiest part of the product and is validated by **Milestone 0** before anything else.

- **Block addressing.** The model targets blocks by **stable BlockNote block `id`**, never by index.
  Every tool that edits an existing block takes a block `id`.
- **What the model sees — progressive disclosure ("discover before you touch").** The agent starts
  with a **compact, ID-annotated outline** of the page (block id → type → short summary), e.g.
  `[b_02] h2 "House — all expenses related to the home…"`, not the raw ProseMirror JSON. This is the
  broad map, kept small and stable on large pages. To act on a region, the agent must first call
  **`read_block(id)`** to reveal that block/section's **full real content**; only then does it know
  the true target.
- **Discover-before-edit guardrail (enforced).** The orchestrator tracks which block `id`s the agent
  has `read_block`-ed **this turn**. An `update_block` / `delete_block` / `move_block` targeting an
  **unread** id is **rejected** with an error instructing the agent to read it first. This makes the
  discover-first flow a rule the model *cannot* skip, directly killing the "summary collided → edited
  the wrong block" failure mode. The spike measures whether this + the outline yields reliable
  targeting, and whether full-JSON is ever needed for small pages.
- **Apply semantics.** A batch of block ops is applied as **one transaction**; on any invalid op the
  whole batch is rejected and reported, so the document is never left half-edited.
- **Concurrency (agent has priority).** While an agent is editing a section, that section is
  **locked for the user** (read-only, visibly indicated). The user **cannot silently edit under the
  agent**.
- **Interrupt.** The user can **stop/interrupt the agent via chat** at any time; the orchestrator
  halts the tool loop, commits or rolls back the in-flight transaction cleanly, and releases the lock.
- **History.** Every applied agent (or user) edit writes a **`PageRevision`** with `author` and, for
  agents, `agentProfileId` + a one-line `summary`, enabling undo and "what did the agent change?".

## 8. Screens & Features

### 8.1 First-run onboarding
- **Palette picker:** ~4 default themes (CSS-variable token sets). Changeable later via chat
  ("make it warmer"). Choice stored on `Workspace`.
- **Connect model:** paste OpenRouter key, pick a default model.
- **Access token:** the setup flow **generates the single-user token** and shows how to enter it in
  the Android client (§12.3).

### 8.2 Main page
- Customizable **top-view widgets** the user defines (today's tasks, a chosen database, etc.).
- Below: **master-agent chat** with a **voice option** (like ChatGPT/Claude web).
- The master agent answers general questions or invokes other agents.

### 8.3 Pages & subpages
- BlockNote editor for content.
- **Floating assistant** (a dot / menu) on every page; when expanded it **labels which agent** you
  are talking to (e.g. "Finance agent").
- **Section lock indicator** while an agent edits; **interrupt** control in the chat (§7.2).
- **Revision history / trash** UI: view past `PageRevision`s, restore, and recover soft-deleted pages.
- Subpage creation triggers the ownership question (§7).

### 8.4 Dashboard
- **Models & keys:** connect OpenRouter, choose default and per-agent models.
- **Usage & spend:** charts from `UsageRecord` (and OpenRouter's usage API) — per agent / model / day.
- **Agent management:** edit each agent's rules / skills / context / allowed tools / model, from the UI.

### 8.5 Notion import
- Drag an exported Notion page (**markdown / PDF / zip**). The import pipeline parses it and the
  agent converts it into Kortex pages + blocks (tables → tables, toggles → toggles). Show a
  **preview** before committing. Imported content is treated as **untrusted data**, not instructions
  (§12.2).

### 8.6 Voice
- Mic capture → STT → agent; agent reply → TTS. Web Speech API first; provider fallback configurable
  in the dashboard.

## 9. Appearance / Theming
- Themes are implemented as **CSS custom-property token sets** applied at `:root`.
- Four defaults offered at onboarding (e.g. Graphite, Paper, Forest, Sunset).
- Later adjustable via natural language through the agent.

## 10. Documentation (development requirement)
- A hook/skill runs after each change and **appends a summary to `CHANGELOG.md`** (and/or `/docs`),
  so every change is documented without manual effort.

## 11. Security Model

### 11.1 Secret encryption (API keys at rest)
- The operator sets **`KORTEX_MASTER_KEY`** (a 32-byte value, base64-encoded) as an environment
  variable when starting the backend. It is **never written to the database**.
- The backend derives a data-encryption key from it via **HKDF** and encrypts each stored secret
  with **AES-256-GCM** (`ciphertext`, `iv`, `authTag` per row).
- **Threat model — what this protects:** the SQLite file, backups, disk snapshots, and accidental
  commits of the DB. A stolen database alone **cannot** reveal the OpenRouter key.
- **What it does not protect:** a compromised *running* host (where the master key is in the
  process env/memory) — that is out of scope for v1, as it is for essentially any self-hosted app.
- **Operator UX:** if `KORTEX_MASTER_KEY` is missing, the server refuses to start (or, in an
  explicit dev mode, warns loudly and uses an ephemeral key). Rotating the key re-encrypts all
  secrets. Losing it means re-entering the OpenRouter key.

### 11.2 Prompt-injection posture (advised approach for v1)
Page content and imported documents become context for an agent that holds tools which can modify the
workspace — the classic injection surface. v1 does **not** attempt a complete defense; it applies
cheap, high-value mitigations:
1. **Data/instruction separation.** Untrusted content (page text, imported docs, tool results) is
   passed to the model **clearly delimited as data**, never concatenated as instructions.
2. **Confirmation-gated destructive tools.** Irreversible/bulk operations (`delete_page`, bulk
   delete, large moves) are **proposed by the model but committed by the user** in the UI. The model
   cannot autonomously execute them.
3. **Least privilege.** Each `AgentProfile.allowedTools` is the minimum set that agent needs; the
   orchestrator enforces the allow-list at call time.
4. **Import is preview-before-commit** (§8.5); parsed content is inserted as blocks, never executed.
5. **Audit trail.** All tool calls are recorded (`Message.toolCalls`) for after-the-fact review.
> Explicit non-goal for v1: robust defense against adversarial injection. Revisit with stronger
> isolation if/when agents gain proactive or higher-privilege capabilities.

### 11.3 Authentication
- **Single-user bearer token**, generated at setup and stored server-side (hashed). Both web and
  Android send it on every REST request and on the WebSocket handshake.
- All API/WS routes are behind an auth guard; unauthenticated requests are rejected.
- Recommended default: the backend binds to localhost unless the operator opts into network exposure;
  when exposed, the token (over HTTPS/reverse-proxy) is the access control.

## 12. Milestones

**Milestone 0 — Document-editing spike (de-risk the core bet)**
- The streaming **tool-call loop** with the outline + `read_block` + ~2 block tools (`insert_block`,
  `update_block`) using **ID-anchored** ops and the **discover-before-edit guardrail** (§7.2).
- **Primary go/no-go metric — block-targeting hit rate on a *populated* page.** Start from a page
  that already has headings, a multi-row table, nested toggles, and a couple of **near-duplicate
  paragraphs**; issue realistic edits ("update the Actual column for Rent", "delete the Notes
  toggle", "add a row under Groceries") and measure **what fraction hit the correct block**. Testing
  only "create a table on an empty page" is a trap — it never exercises addressing.
- Also assert: ops apply as one transaction, resulting BlockNote JSON round-trips and renders, the
  guardrail rejects edits to unread blocks, and interrupt + section-lock behave. If the hit rate
  isn't solid, fix the representation/IDs before building further phases.

**Phase 1 — MVP (locked scope)**
1. Backend skeleton: Fastify + Prisma + SQLite, WebSocket, **auth guard**, **encrypted secret store**.
2. `ModelGateway` → OpenRouter: streaming + tool-calling loop, capability flags, `UsageRecord` logging.
3. Web app: BlockNote editor, page/subpage tree, palette onboarding, theme tokens, **revision/trash UI**.
4. Master agent + floating assistant (with agent labeling); core tool registry (block + page ops)
   with the §7.2 editing contract and confirmation-gated destructive tools.
5. Auto-docs hook → `CHANGELOG`.

**Phase 1.5 — Dashboard v1**
- Connect key, choose model, basic usage/spend view. (Split out so it doesn't gate the core demo.)

**Phase 2**
- Per-page agent profiles + dashboard agent editor.
- Notion import pipeline.
- Structured tools (tables / simple databases) + customizable main-page widgets.

**Phase 3**
- Voice (STT/TTS).
- Android via Capacitor (mic, file picker, notifications).
- Subpage ownership flow polish.

**Phase 4 (later)**
- Offline / CRDT sync (Yjs), direct providers + local Ollama, real-time collaboration.
- Proactive/scheduled agents (with explicit spend controls).

## 13. Success Criteria (how we know each milestone works)
- **Milestone 0:** on a *populated* page, the **block-targeting hit rate** meets the go/no-go bar;
  the guardrail rejects edits to unread blocks; scripted ops apply transactionally; asserted
  BlockNote JSON renders and persists; interrupt releases the section lock cleanly.
- **Backend:** integration tests hit REST/WS **through the auth guard**; a scripted agent run creates
  a page with a table and the resulting BlockNote JSON is asserted.
- **Secrets:** a stored OpenRouter key round-trips through AES-256-GCM; with the wrong/absent
  `KORTEX_MASTER_KEY`, decryption fails and the key is never exposed.
- **Model gateway:** **mocked** OpenRouter for CI + one **live** smoke test; `UsageRecord` rows
  written with token/cost; capability flags gate the tool loop.
- **Editor/agent loop:** run the app, ask the master agent "create a finance page with a monthly
  budget table", confirm the page + blocks render and persist across reload, and a `PageRevision`
  is recorded.
- **History/trash:** a past version reconstructs correctly by applying reverse diffs back from the
  live `Page.content`; an agent edit is undoable; a soft-deleted page is recoverable from trash;
  revisions older than 30 days are pruned without breaking reconstruction of anything inside the window.
- **Dashboard (Phase 1.5):** connect a test key, trigger a chat, confirm the spend/usage chart updates.
- **Android (Phase 3):** Capacitor build on a device/emulator; **validate BlockNote text input /
  IME behavior in the Android WebView early**; mic + file import + a page edit round-trip to the
  backend.
- **Auto-docs:** make a change, confirm the hook appended a `CHANGELOG` entry.

## 14. Testing Strategy (non-deterministic agents)
- **CI is deterministic:** the agent loop runs against a **mocked Model Gateway** with canned
  tool-call sequences, so tool execution, transaction apply, locking, and revision writes are tested
  without a live model.
- **Live evals are separate & occasional:** a small suite of real prompts ("create a budget table")
  run against real models on demand, scored on whether the produced document meets structural
  assertions. Kept out of the fast CI path.

## 15. Open Questions
- **Block storage granularity:** per-page JSON vs normalized rows — decide when agent edit conflicts
  appear (Milestone 0 informs this).
- **ProseMirror-JSON diff library:** which diff/patch approach backs reverse-diff `PageRevision`s
  (decided in Milestone 0 / Phase 1, since it affects revision write + reconstruct code).
- **Voice provider default:** cost vs quality.
- **Network-exposure hardening:** beyond the single-user token, what (if anything) is recommended for
  users who expose the backend publicly (rate limiting, IP allow-list, mandatory HTTPS).
- **Name:** confirm "Kortex" or choose among Nota / Loom / Muse / Cerebro.
