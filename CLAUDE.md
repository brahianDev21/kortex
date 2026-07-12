# Kortex — Claude working brief

> An open-source, AI-native, block-based workspace — "a Notion you can talk to, that builds itself."
> **`SPEC.md` and `features/*.feature` are the source of truth.** This file is the fast index; when
> a decision here feels ambiguous, read the cited SPEC section.

**Status:** Milestone 0 + Phases 1, 1.5, 2 implemented (`server/` Fastify+Prisma backend, `web/` React
editor). Phases 3–4 not started. See `PROGRESS.md` for the per-feature state. `SPEC.md` (v0.2) and
`features/*.feature` remain the source of truth for intended behavior.
**License:** **AGPL-3.0-or-later (locked)** → every dependency must be AGPL-compatible. Check before adding.

## Locked stack (SPEC §4/§5.1) — do not propose alternatives
| Layer | Choice |
|---|---|
| Language | **TypeScript** end-to-end |
| Frontend | React 18 + Vite · **BlockNote** (ProseMirror) editor · TanStack Query · Zustand/Jotai · Tailwind + CSS-variable theming |
| Backend | **Node + Fastify** · **Prisma + SQLite** · WebSocket for chat/agent streaming |
| AI | **OpenRouter** behind a `ModelGateway` interface — streaming + tool-calling loop + per-model capability flags |
| Android | **Capacitor 6** WebView wrapper around the same web build (Phase 3) |
| Tests | **Vitest** + **Cucumber-js (TS)** bound to `features/*.feature` |
| Deployment | **Self-hosted**, single-user per backend (localhost or user's VPS) |

Do **not** build a block editor from scratch (adopt BlockNote). Do **not** add multi-tenant/multi-user,
real-time collab, or offline/CRDT — all explicitly out of scope for v1.

## The core bet — agent↔document editing contract (SPEC §7.2) — internalize before touching agent code
- **Blocks are addressed by stable BlockNote block `id`, never by index.** Every edit tool takes an `id`.
- **Progressive disclosure:** the agent first sees a compact, ID-annotated **outline** (id → type →
  short summary), not raw ProseMirror JSON.
- **Discover-before-edit guardrail (enforced):** `update_block` / `delete_block` / `move_block` on an
  `id` the agent has not `read_block`-ed **this turn** is **rejected**. This kills the "edited the wrong
  near-duplicate block" failure mode. Do not weaken it.
- **Apply semantics:** a batch of block ops applies as **one transaction** — any invalid op rejects the
  whole batch; the document is never left half-edited.
- **Concurrency:** while an agent edits a section it is **locked read-only for the user**; the user can
  **interrupt via chat**, which halts the tool loop and cleanly commits/rolls back + releases the lock.
- **History:** every applied edit writes a **`PageRevision`** (`author`, `agentProfileId`, one-line `summary`).

## Non-negotiable invariants
- **Migrations (§6.1):** Prisma Migrate is the source of truth; commit every migration; server runs
  `prisma migrate deploy` on start. **NEVER `prisma db push`** against a real DB — a hook blocks it.
- **Secrets (§11.1):** operator-set env `KORTEX_MASTER_KEY` → HKDF → **AES-256-GCM** per secret
  (`ciphertext`/`iv`/`authTag`). The master key is **never** written to the DB; plaintext secrets are
  **never** returned to the client. Server refuses to start if the key is missing (dev mode warns loudly).
- **Auth (§11.3):** single-user **bearer token** (stored hashed) on **every** REST request and the WS
  handshake; all routes behind an auth guard.
- **Prompt injection (§11.2):** untrusted content (page text, imported docs, tool results) is passed to
  the model **clearly delimited as data, never concatenated as instructions**. Destructive tools
  (`delete_page`, bulk delete/move) are **confirmation-gated** — proposed by the model, committed by the
  user. Each `AgentProfile.allowedTools` is **least-privilege**, enforced at call time.
- **Reactive only (v1):** agents act only in response to a user request — no background/scheduled LLM spend.

## Revisions (§6) — reverse diffs
Live document is always `Page.content`. Each `PageRevision.diff` is the **reverse** patch stepping the
newer state back one version; reconstruct by walking backward from the live head. Retained 30 days, then
the oldest tail is pruned (never breaks the chain). Pages soft-delete via `deletedAt` (trash).

## Testing model (§14) — non-deterministic agents
- **CI is deterministic:** the agent loop runs against a **mocked `ModelGateway`** with canned
  tool-call sequences — tool execution, transaction apply, locking, revision writes all tested without a
  live model. Keep this path fast and model-free.
- **Live evals are separate & occasional** (real prompts vs real models, scored on structural assertions);
  keep them out of the fast CI path. See `/spike` for the Milestone 0 block-targeting eval.

## Build order (SPEC §12)
**Milestone 0** (de-risk first): the streaming tool-call loop with outline + `read_block` +
`insert_block`/`update_block`, ID-anchored, guardrail enforced. **Go/no-go = block-targeting hit rate on a
*populated* page** (headings, multi-row table, nested toggles, near-duplicate paragraphs). Testing on an
empty page is a trap — it never exercises addressing. → **Phase 1** MVP (backend skeleton, ModelGateway,
web editor + tree + onboarding + revision/trash UI, master agent + tool registry, auto-docs hook) →
**1.5** dashboard → **2** per-page profiles + Notion import + tables → **3** voice + Android.

## Environment notes for Claude
- Hooks (`.claude/settings.json`): a `db push` guard, a CHANGELOG auto-doc on edits, format-on-save
  (no-ops until Prettier is installed).
- Project skills: **`/features`** (run/dry-run the Gherkin specs, `@milestone0` first) and **`/spike`**
  (the Milestone 0 block-targeting eval).
- Recommended MCPs: **Context7** (live library docs) — cite it for BlockNote/Prisma/Fastify APIs instead
  of guessing.
- **Claude-in-Chrome / Playwright is a last resort — it burns tokens.** Its results (screenshots, page
  reads, DOM dumps) stay in context for the whole session, so every browser call keeps costing tokens long
  after it ran. Default to cheaper verification: read code, run **Vitest/Cucumber-js**, use **`/features`**
  or **`/spike`**, or ask the user to check the UI. Use the browser MCP **only** when a task truly needs a
  live browser (reproducing a render/interaction bug in the running editor, or a visual check the user
  explicitly asks for) — not for routine work. When you must: load all tools in **one** ToolSearch call, do
  the minimum interactions, prefer targeted `find`/console reads over full-page reads/screenshots, don't
  call `tabs_context_mcp` reflexively at session start, and **`/compact` afterward** to flush results.
- Open name question: "Kortex" is a working title (§15).
- **Local-personal additions are gitignored.** Files matching `server/prisma/seed.local.ts`
  and any future `*.local.ts` siblings hold this developer's working data (personal seed
  tasks, scratch scripts). Do NOT commit them, do NOT mention them in PRs/CHANGELOG, do
  NOT propose them as a "fix" when they appear untracked. If asked to add a personal
  script, mirror it under `*.local.*` and update `server/.gitignore`.
