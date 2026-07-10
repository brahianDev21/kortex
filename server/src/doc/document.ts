// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pure, immutable, ID-anchored operations over the BlockNote-shaped document (SPEC §7.2). Every
// mutating op clones the input, targets blocks by stable `id` (never index), walks nested `children`,
// and throws if a targeted id is missing so a batch can be rejected atomically.
import type {
  Block,
  Doc,
  OutlineEntry,
  InsertPosition,
  TableColumn,
  TableProps,
  TableRow,
} from "./types.js";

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
  // A table is summarized by its shape (rows × columns) and the column headers, so the agent can target it
  // by id without dumping the full grid into the outline (SPEC §7.2 — progressive disclosure).
  if (block.type === "table") return summarizeTable(block.props);
  const text = (block.text ?? "").replace(/\s+/g, " ").trim();
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text;
}

function summarizeTable(props: unknown): string {
  const table = parseTableProps(props);
  if (!table) return "table";
  const cols = table.columns.map((c) => c.name).join(", ");
  return `table ${table.rows.length}×${table.columns.length} (${cols})`;
}

/** Rebuild the table block summary from props + sizes (used after structural mutations). */
function tableSummary(props: unknown, rowsLen: number, colsLen: number): string {
  const table = parseTableProps(props);
  if (!table) return `table ${rowsLen}×${colsLen}`;
  return `table ${table.rows.length}×${table.columns.length} (${table.columns.map((c) => c.name).join(", ")})`;
}

/** Safe parser — a stray `props` shape shouldn't crash the outline, just fall back to "table". */
function parseTableProps(props: unknown): TableProps | null {
  if (!props || typeof props !== "object") return null;
  const p = props as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(p.columns) || !Array.isArray(p.rows)) return null;
  const columns: TableColumn[] = [];
  for (const c of p.columns) {
    if (!c || typeof c !== "object") return null;
    const cc = c as { id?: unknown; name?: unknown };
    if (typeof cc.id !== "string" || typeof cc.name !== "string") return null;
    columns.push({ id: cc.id, name: cc.name });
  }
  const rows: TableRow[] = [];
  for (const r of p.rows) {
    if (!r || typeof r !== "object") return null;
    const rr = r as { id?: unknown; cells?: unknown };
    if (typeof rr.id !== "string" || !rr.cells || typeof rr.cells !== "object") return null;
    const cells: Record<string, string> = {};
    for (const [k, v] of Object.entries(rr.cells as Record<string, unknown>)) {
      cells[k] = typeof v === "string" ? v : String(v ?? "");
    }
    rows.push({ id: rr.id, cells });
  }
  return { columns, rows };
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
  args: { block: Block; anchorId: string | null; position: InsertPosition }
): Doc {
  const next = clone(doc);
  // A null anchor targets the document root (used to write into an EMPTY page).
  // `null` + "before" → prepend; `null` + "after" → append. This is NOT index-based addressing;
  // the agent never reads by index (SPEC §7.2).
  if (args.anchorId === null) {
    const index = args.position === "before" ? 0 : next.length;
    next.splice(index, 0, structuredClone(args.block));
    return next;
  }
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

// --- Tables (SPEC §7.1 — structured tools) ----------------------------------
//
// These helpers compose into the same atomic `applyBatch` path as the generic block ops. They clone, throw
// on a missing/malformed target, and never mutate the input. The outline summarizes a table as
// `table R×C (col1, col2, ...)`; `read_block` returns the table block itself (full props), so the agent can
// inspect row ids / column ids before adding rows or cells.

/** A read-only filter over a table's rows, applied client-side after locating the table by id. */
export interface TableRowFilter {
  columnId: string;
  op: "equals" | "contains";
  value: string;
}

/** Result of `queryTable` — the table's schema + the rows that survived the optional filter. */
export interface TableQueryResult {
  columns: TableColumn[];
  rows: TableRow[];
}

/**
 * Locate a table block by id and return its columns + rows, optionally filtered.
 *
 * Read-only: never mutates `doc`. `contains` is case-insensitive substring match; `equals` is exact, also
 * case-insensitive (so the agent can rely on the same case-folding on both ops). Throws if the target is
 * missing or is not a table — the caller (the `query_table` tool) wraps that in an `Error: …` string the
 * model can recover from. Validation of the filter's `columnId` is deferred to the apply step so a typo
 * returns the same error shape as a missing block.
 */
export function queryTable(
  doc: Doc,
  tableId: string,
  filter?: TableRowFilter
): TableQueryResult {
  const block = findBlock(doc, tableId);
  if (!block) throw new Error(`query_table: block "${tableId}" not found`);
  if (block.type !== "table") throw new Error(`query_table: block "${tableId}" is not a table`);
  const table = parseTableProps(block.props);
  if (!table) throw new Error(`query_table: table "${tableId}" has malformed props`);
  const columns = table.columns;
  const rows = table.rows;
  if (!filter) return { columns, rows };
  if (!columns.some((c) => c.id === filter.columnId)) {
    throw new Error(`query_table: column "${filter.columnId}" not found in table "${tableId}"`);
  }
  const needle = filter.value.toLowerCase();
  const matched = rows.filter((r) => {
    const cell = r.cells[filter.columnId] ?? "";
    const hay = cell.toLowerCase();
    return filter.op === "equals" ? hay === needle : hay.includes(needle);
  });
  return { columns, rows: matched };
}

/** Build a fresh table block. Caller picks the `id` so it can reference it in the same batch (insert anchor). */
export function buildTableBlock(id: string, props: TableProps): Block {
  return {
    id,
    type: "table",
    props: {
      columns: props.columns.map((c) => ({ id: c.id, name: c.name })),
      rows: props.rows.map((r) => ({ id: r.id, cells: { ...r.cells } })),
    },
    text: `table ${props.rows.length}×${props.columns.length}`,
  };
}

/**
 * Append a row to an existing table. The row id is generated deterministically from a counter the caller
 * passes (the controller bumps it per op) so batch apply stays reproducible. Cells are merged by column
 * id — unknown columns are ignored so an agent typo never widens the schema.
 */
export function addRow(doc: Doc, tableId: string, args: { rowId: string; cells: Record<string, string> }): Doc {
  const next = clone(doc);
  const at = locate(next, tableId);
  if (!at) throw new Error(`add_row: table "${tableId}" not found`);
  if (at.block.type !== "table") throw new Error(`add_row: block "${tableId}" is not a table`);
  const table = parseTableProps(at.block.props);
  if (!table) throw new Error(`add_row: table "${tableId}" has malformed props`);
  const filteredCells: Record<string, string> = {};
  for (const col of table.columns) {
    filteredCells[col.id] = args.cells[col.id] ?? "";
  }
  const newRows = [...table.rows, { id: args.rowId, cells: filteredCells }];
  at.block.props = { columns: table.columns, rows: newRows };
  at.block.text = tableSummary(at.block.props, newRows.length, table.columns.length);
  return next;
}

/** Append a column to an existing table. Existing rows get an empty cell for the new column. */
export function addColumn(doc: Doc, tableId: string, args: { columnId: string; name: string }): Doc {
  const next = clone(doc);
  const at = locate(next, tableId);
  if (!at) throw new Error(`add_column: table "${tableId}" not found`);
  if (at.block.type !== "table") throw new Error(`add_column: block "${tableId}" is not a table`);
  const table = parseTableProps(at.block.props);
  if (!table) throw new Error(`add_column: table "${tableId}" has malformed props`);
  if (table.columns.some((c) => c.id === args.columnId)) {
    throw new Error(`add_column: column "${args.columnId}" already exists in table "${tableId}"`);
  }
  const newColumns = [...table.columns, { id: args.columnId, name: args.name }];
  const newRows = table.rows.map((r) => ({ id: r.id, cells: { ...r.cells, [args.columnId]: "" } }));
  at.block.props = { columns: newColumns, rows: newRows };
  at.block.text = tableSummary(at.block.props, newRows.length, newColumns.length);
  return next;
}

/** Update a single cell by `tableId` + `rowId` + `columnId`. Throws if any id is unknown. */
export function updateCell(
  doc: Doc,
  args: { tableId: string; rowId: string; columnId: string; value: string }
): Doc {
  const next = clone(doc);
  const at = locate(next, args.tableId);
  if (!at) throw new Error(`update_cell: table "${args.tableId}" not found`);
  if (at.block.type !== "table") throw new Error(`update_cell: block "${args.tableId}" is not a table`);
  const table = parseTableProps(at.block.props);
  if (!table) throw new Error(`update_cell: table "${args.tableId}" has malformed props`);
  if (!table.columns.some((c) => c.id === args.columnId)) {
    throw new Error(`update_cell: column "${args.columnId}" not found in table "${args.tableId}"`);
  }
  const rowIdx = table.rows.findIndex((r) => r.id === args.rowId);
  if (rowIdx === -1) throw new Error(`update_cell: row "${args.rowId}" not found in table "${args.tableId}"`);
  const newRows = table.rows.map((r, i) =>
    i === rowIdx ? { ...r, cells: { ...r.cells, [args.columnId]: args.value } } : r
  );
  at.block.props = { columns: table.columns, rows: newRows };
  return next;
}
