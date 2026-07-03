# Kortex — Feature specs (Gherkin)

These `.feature` files are the **behavioral acceptance spec** for Kortex, derived from
[`../SPEC.md`](../SPEC.md) (v0.2). They cover **Milestone 0 + Phase 1 MVP** only. Phase 2–4
behavior (Notion import, voice, Android, per-page profile editor, dashboard charts) is
intentionally not yet specified here.

Each scenario is declarative and business-readable; a comment above every `Feature` names the
SPEC section(s) it traces to. These files are the target that the Milestone 0 spike and Phase 1
tests are written to satisfy — no step definitions or app code exist yet.

## Files

| File | Focus | SPEC |
|---|---|---|
| `agent-block-editing.feature` | **Core bet:** outline, discover-before-edit guardrail, ID-anchored transactional edits, section lock, interrupt | §7.2, Milestone 0 |
| `page-revisions.feature` | Reverse-diff history, undo, 30-day pruning, trash | §6, §7.2, §8.3 |
| `authentication.feature` | Single-user token on REST + WS | §11.3 |
| `secret-encryption.feature` | `KORTEX_MASTER_KEY` → AES-256-GCM at rest | §11.1 |
| `prompt-injection-guardrails.feature` | Confirmation-gated destructive tools, least-privilege tools, untrusted-as-data | §11.2 |
| `onboarding.feature` | Palette, connect model, generate token | §8.1 |
| `page-tree.feature` | Pages/subpages, ownership question | §7, §8.3 |
| `master-agent-chat.feature` | Answer/route, reactive-only, agent labeling | §2, §7, §8.2 |
| `model-gateway.feature` | Streaming tool loop, usage logging, capability flags | §5.1, §13 |

## Tags

- `@milestone0` — the de-risking spike; **run these first**. Currently only
  `agent-block-editing.feature`.
- `@phase1` — Phase 1 MVP behavior.
- `@security` — auth, secrets, injection guardrails.
- `@agent` — agent orchestration / editing behavior.
- `@history` — revisions and trash.

## Running (once a runner exists)

A Cucumber-js (TypeScript) runner will bind step definitions to these scenarios. Until then,
validate structure with a Gherkin parser dry-run and keep scenarios in sync with `SPEC.md`.
Suggested first slice: `@milestone0`.
