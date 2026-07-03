// SPDX-License-Identifier: AGPL-3.0-or-later
// A BlockNote-shaped document subset for the Milestone-0 backend spike (SPEC §6, §7.2). Ops are
// addressed by stable block `id`; this generalizes to the real @blocknote/core JSON in the web slice.

export interface Block {
  /** Stable id — the only way blocks are addressed (never by index). */
  id: string;
  /** Block type, e.g. "h1", "h2", "paragraph", "table", "toggle". */
  type: string;
  /** Arbitrary block properties (e.g. table rows, toggle collapsed state). */
  props?: Record<string, unknown>;
  /** Simplified textual content, used for outline summaries. */
  text?: string;
  /** Nested blocks (toggles, list items, table rows, ...). */
  children?: Block[];
}

export type Doc = Block[];

/** One outline row shown to the agent — ID-annotated, summary only, never raw block internals. */
export interface OutlineEntry {
  id: string;
  type: string;
  summary: string;
  depth: number;
}

export type InsertPosition = "before" | "after";

/** ID-anchored block operations the agent composes (SPEC §7.1). */
export type BlockOp =
  | { kind: "insert_block"; block: Block; anchorId: string; position: InsertPosition }
  | { kind: "update_block"; id: string; patch: Partial<Omit<Block, "id">> }
  | { kind: "delete_block"; id: string }
  | { kind: "move_block"; id: string; anchorId: string; position: InsertPosition };
