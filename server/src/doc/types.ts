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

// --- Tables (SPEC §7.1, §8 — Phase 2 structured tools) ----------------------
//
// A table is a single Block of `type: "table"` whose `props` carry the canonical schema (columns + rows).
// It never lives in its own Prisma table — it's content inside `Page.content` JSON, so existing block ops
// (`update_block`, `delete_block`, …) target it by id like every other block. The structured tools in
// `toolRunner.ts` (`create_table`, `add_row`, `add_column`) compose into `apply_edits` as table-specific
// BlockOps that the controller applies atomically through the same transaction path.

/** A table column — stable id lets `updateCell` target individual cells across add/move ops. */
export interface TableColumn {
  id: string;
  name: string;
}

/** A table row — cells are keyed by column id, so dropping/reordering columns stays a no-op for cells. */
export interface TableRow {
  id: string;
  cells: Record<string, string>;
}

/** Canonical table props — read by `read_block` (full table) and the outline (summarized as `R×C`). */
export interface TableProps {
  columns: TableColumn[];
  rows: TableRow[];
}

/** One outline row shown to the agent — ID-annotated, summary only, never raw block internals. */
export interface OutlineEntry {
  id: string;
  type: string;
  summary: string;
  depth: number;
}

export type InsertPosition = "before" | "after";

/** ID-anchored block operations the agent composes (SPEC §7.1).
 *
 * For `insert_block` and `create_table`, `anchorId` may be `null` to address the document root.
 * `null` + `position: "after"`  → append to the end of the root.
 * `null` + `position: "before"` → prepend to the start of the root.
 * Use this when the page is empty (`content === "[]"`) — there is no block id to anchor to.
 * `move_block` always requires a real anchor (no root-relative moves).
 */
export type BlockOp =
  | { kind: "insert_block"; block: Block; anchorId: string | null; position: InsertPosition }
  | { kind: "update_block"; id: string; patch: Partial<Omit<Block, "id">> }
  | { kind: "delete_block"; id: string }
  | { kind: "move_block"; id: string; anchorId: string; position: InsertPosition }
  // Structured-table ops (SPEC §7.1): create a new table, append a row, append a column, update a cell.
  | { kind: "create_table"; blockId: string; anchorId: string | null; position: InsertPosition; props: TableProps }
  | { kind: "add_row"; id: string; cells: Record<string, string> }
  | { kind: "add_column"; id: string; name: string }
  | { kind: "update_cell"; tableId: string; rowId: string; columnId: string; value: string };
