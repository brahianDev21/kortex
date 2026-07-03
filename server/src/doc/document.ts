// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pure, immutable, ID-anchored operations over the BlockNote-shaped document (SPEC §7.2). Every
// mutating op clones the input, targets blocks by stable `id` (never index), walks nested `children`,
// and throws if a targeted id is missing so a batch can be rejected atomically.
import type { Block, Doc, OutlineEntry, InsertPosition } from "./types.js";

const SUMMARY_MAX = 80;

/** Flat, ID-annotated outline (id → type → short summary) — the compact map the agent starts from. */
export function buildOutline(doc: Doc): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const walk = (blocks: Doc, depth: number): void => {
    for (const b of blocks) {
      out.push({ id: b.id, type: b.type, summary: summarize(b), depth });
      if (b.children?.length) walk(b.children, depth + 1);
    }
  };
  walk(doc, 0);
  return out;
}

function summarize(block: Block): string {
  const text = (block.text ?? "").replace(/\s+/g, " ").trim();
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text;
}

/** Find a block by id anywhere in the tree (returns a reference within `doc`). */
export function findBlock(doc: Doc, id: string): Block | null {
  for (const b of doc) {
    if (b.id === id) return b;
    if (b.children) {
      const found = findBlock(b.children, id);
      if (found) return found;
    }
  }
  return null;
}

/** The "zoom in" step — reveal a block's full real content before editing it (SPEC §7.2). */
export function readBlock(doc: Doc, id: string): Block | null {
  return findBlock(doc, id);
}

interface Location {
  parent: Block[];
  index: number;
  block: Block;
}

/** Locate a block's containing array + index (mutable search, used on clones). */
function locate(doc: Doc, id: string): Location | null {
  for (let i = 0; i < doc.length; i++) {
    const block = doc[i]!;
    if (block.id === id) return { parent: doc, index: i, block };
    if (block.children) {
      const nested = locate(block.children, id);
      if (nested) return nested;
    }
  }
  return null;
}

function clone(doc: Doc): Doc {
  return structuredClone(doc);
}

export function insertBlock(
  doc: Doc,
  args: { block: Block; anchorId: string; position: InsertPosition }
): Doc {
  const next = clone(doc);
  const at = locate(next, args.anchorId);
  if (!at) throw new Error(`insert_block: anchor block "${args.anchorId}" not found`);
  const index = args.position === "before" ? at.index : at.index + 1;
  at.parent.splice(index, 0, structuredClone(args.block));
  return next;
}

export function updateBlock(doc: Doc, id: string, patch: Partial<Omit<Block, "id">>): Doc {
  const next = clone(doc);
  const at = locate(next, id);
  if (!at) throw new Error(`update_block: block "${id}" not found`);
  Object.assign(at.block, patch);
  return next;
}

export function deleteBlock(doc: Doc, id: string): Doc {
  const next = clone(doc);
  const at = locate(next, id);
  if (!at) throw new Error(`delete_block: block "${id}" not found`);
  at.parent.splice(at.index, 1);
  return next;
}

export function moveBlock(
  doc: Doc,
  id: string,
  args: { anchorId: string; position: InsertPosition }
): Doc {
  if (id === args.anchorId) throw new Error(`move_block: cannot move block "${id}" relative to itself`);
  const next = clone(doc);
  const from = locate(next, id);
  if (!from) throw new Error(`move_block: block "${id}" not found`);
  const [moved] = from.parent.splice(from.index, 1);
  // Re-locate the anchor after removal so indices are correct even within the same parent.
  const at = locate(next, args.anchorId);
  if (!at) throw new Error(`move_block: anchor block "${args.anchorId}" not found`);
  const index = args.position === "before" ? at.index : at.index + 1;
  at.parent.splice(index, 0, moved!);
  return next;
}
