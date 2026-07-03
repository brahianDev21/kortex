---
name: spike
description: Run the Milestone 0 document-editing spike — the block-targeting hit-rate eval that de-risks Kortex's core bet (SPEC §7.2, §12, §13). Use when the user wants to validate agent block-editing reliability, measure the go/no-go metric, or exercise the discover-before-edit guardrail on a populated page.
---

# Milestone 0 — block-targeting spike

This is the **riskiest part of the product** and gates everything after it (SPEC §12). The goal is a
single number: **the block-targeting hit rate on a *populated* page.**

## The one rule that matters
**Never evaluate on an empty page.** "Create a table on a blank page" never exercises addressing and is
an explicit trap in the spec. Always start from a page that already contains:
- multiple headings,
- a **multi-row table**,
- **nested toggles**,
- and a couple of **near-duplicate paragraphs** (the collision case the guardrail must defeat).

## What to run
1. **Seed** the populated fixture page above (BlockNote JSON with stable block `id`s).
2. Drive the **streaming tool-call loop** with the Milestone 0 toolset: the ID-annotated **outline** +
   `read_block(id)` + `insert_block` + `update_block`, ID-anchored, with the **discover-before-edit
   guardrail** enforced (edits to unread `id`s are rejected).
3. Issue realistic edits, e.g.:
   - "update the Actual column for **Rent**"
   - "delete the **Notes** toggle"
   - "add a row under **Groceries**"
4. **Measure** the fraction of ops that hit the **correct block** → the go/no-go metric.

## Assertions (SPEC §13)
- Ops apply as **one transaction**; an invalid op rejects the whole batch (document never half-edited).
- Resulting BlockNote JSON **round-trips and renders**.
- The guardrail **rejects** edits to unread blocks.
- **Interrupt** + **section-lock** behave (loop halts, lock releases cleanly).

## Reporting
Report the hit rate against the go/no-go bar. If it isn't solid, the fix is the **representation / block
IDs / outline**, not more phases — say so plainly and stop. Live-model runs stay separate from CI, which
uses a **mocked ModelGateway** (SPEC §14).
