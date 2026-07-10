// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure, immutable, ID-anchored document operations (SPEC §7.2). No DB.
import { describe, it, expect } from "vitest";
import {
  buildOutline,
  findBlock,
  readBlock,
  insertBlock,
  updateBlock,
  deleteBlock,
  moveBlock,
  buildTableBlock,
  addRow,
  addColumn,
  updateCell,
} from "./document.js";
import type { Doc } from "./types.js";

// The populated fixture from agent-block-editing.feature (near-duplicate b_04/b_06, a table, a toggle).
const fixture = (): Doc => [
  { id: "b_01", type: "h1", text: "Expense categories" },
  { id: "b_02", type: "h2", text: "House" },
  {
    id: "b_03",
    type: "table",
    props: { rows: [{ cells: ["Rent", "1000", "1000"] }] },
    text: "Category, Planned, Actual",
  },
  { id: "b_04", type: "paragraph", text: "Rent is the largest monthly cost of the house" },
  {
    id: "b_05",
    type: "toggle",
    text: "Notes",
    children: [{ id: "b_05a", type: "paragraph", text: "collapsed note" }],
  },
  { id: "b_06", type: "paragraph", text: "Rent is the largest recurring cost of the house" },
];

describe("buildOutline", () => {
  it("returns ID + type + short summary for every block, including nested", () => {
    const outline = buildOutline(fixture());
    const ids = outline.map((o) => o.id);
    expect(ids).toContain("b_01");
    expect(ids).toContain("b_05a"); // nested child included
    const b02 = outline.find((o) => o.id === "b_02");
    expect(b02).toMatchObject({ type: "h2", depth: 0 });
    expect(typeof b02?.summary).toBe("string");
    const child = outline.find((o) => o.id === "b_05a");
    expect(child?.depth).toBe(1);
  });

  it("keeps summaries short (does not dump full block internals)", () => {
    const long = "x".repeat(500);
    const outline = buildOutline([{ id: "b", type: "paragraph", text: long }]);
    expect(outline[0]!.summary.length).toBeLessThan(long.length);
  });
});

describe("findBlock / readBlock", () => {
  it("finds a nested block by id", () => {
    expect(findBlock(fixture(), "b_05a")?.id).toBe("b_05a");
    expect(readBlock(fixture(), "b_05")?.children?.[0]?.id).toBe("b_05a");
  });
  it("returns null for a missing id", () => {
    expect(findBlock(fixture(), "b_99")).toBeNull();
    expect(readBlock(fixture(), "b_99")).toBeNull();
  });
});

describe("updateBlock (ID-anchored, immutable)", () => {
  it("updates only the targeted block among near-duplicates", () => {
    const before = fixture();
    const after = updateBlock(before, "b_06", { text: "UPDATED recurring cost" });
    expect(findBlock(after, "b_06")?.text).toBe("UPDATED recurring cost");
    expect(findBlock(after, "b_04")?.text).toBe(before[3]!.text); // untouched
    expect(before[5]!.text).toBe("Rent is the largest recurring cost of the house"); // input unmutated
  });
  it("throws for a missing id", () => {
    expect(() => updateBlock(fixture(), "b_99", { text: "x" })).toThrow(/b_99/);
  });
});

describe("insert / move address by id, not position", () => {
  it("inserts relative to the anchor id regardless of its index", () => {
    // shuffle so b_03 is not at its original index
    const shuffled: Doc = [...fixture()].reverse();
    const nb = { id: "b_new", type: "paragraph", text: "new" };
    const after = insertBlock(shuffled, { block: nb, anchorId: "b_03", position: "before" });
    const idx = after.findIndex((b) => b.id === "b_new");
    expect(after[idx + 1]!.id).toBe("b_03"); // placed immediately before b_03 wherever it is
  });
  it("moves a block next to an anchor by id", () => {
    const after = moveBlock(fixture(), "b_06", { anchorId: "b_01", position: "after" });
    const ids = after.map((b) => b.id);
    expect(ids.indexOf("b_06")).toBe(ids.indexOf("b_01") + 1);
    expect(after.filter((b) => b.id === "b_06")).toHaveLength(1); // moved, not duplicated
  });
  it("appends to the document root when anchorId is null + position 'after'", () => {
    const empty: Doc = [];
    const a = insertBlock(empty, { block: { id: "a", type: "h1", text: "A" }, anchorId: null, position: "after" });
    const b = insertBlock(a, { block: { id: "b", type: "paragraph", text: "B" }, anchorId: null, position: "after" });
    expect(b.map((bl) => bl.id)).toEqual(["a", "b"]);
  });
  it("prepends to the document root when anchorId is null + position 'before'", () => {
    const empty: Doc = [];
    const a = insertBlock(empty, { block: { id: "a", type: "h1", text: "A" }, anchorId: null, position: "before" });
    const b = insertBlock(a, { block: { id: "b", type: "paragraph", text: "B" }, anchorId: null, position: "before" });
    expect(b.map((bl) => bl.id)).toEqual(["b", "a"]); // newest first
  });
  it("null anchor on a non-empty doc still addresses the root (not an index)", () => {
    const doc: Doc = [
      { id: "x1", type: "paragraph", text: "first" },
      { id: "x2", type: "paragraph", text: "second" },
    ];
    const appended = insertBlock(doc, {
      block: { id: "x_new", type: "paragraph", text: "new" },
      anchorId: null,
      position: "after",
    });
    expect(appended.map((b) => b.id)).toEqual(["x1", "x2", "x_new"]);
  });
});

describe("deleteBlock", () => {
  it("removes a nested block and throws on missing", () => {
    const after = deleteBlock(fixture(), "b_05");
    expect(findBlock(after, "b_05")).toBeNull();
    expect(() => deleteBlock(fixture(), "b_99")).toThrow(/b_99/);
  });
});

// --- Structured tables (SPEC §7.1 — Phase 2) -------------------------------

describe("structured tables (SPEC §7.1)", () => {
  const tableDoc = (): Doc => [
    { id: "h", type: "h2", text: "Budget" },
    {
      id: "t",
      type: "table",
      props: {
        columns: [
          { id: "c1", name: "Category" },
          { id: "c2", name: "Planned" },
        ],
        rows: [{ id: "r1", cells: { c1: "Rent", c2: "1000" } }],
      },
      text: "table 1×2 (Category, Planned)",
    },
    { id: "p", type: "paragraph", text: "note" },
  ];

  it("summarizes a table as `table R×C (col1, col2, ...)` in the outline", () => {
    const outline = buildOutline(tableDoc());
    const t = outline.find((o) => o.id === "t");
    expect(t?.summary).toBe("table 1×2 (Category, Planned)");
    // Outline must not dump the grid — the agent only sees headers + shape here.
    expect(t?.summary).not.toContain("Rent");
  });

  it("read_block returns the full table block (props + cells) for the discover-before-edit zoom-in", () => {
    const block = readBlock(tableDoc(), "t");
    expect(block?.type).toBe("table");
    const props = block?.props as { columns: { id: string; name: string }[]; rows: { cells: Record<string, string> }[] };
    expect(props.columns.map((c) => c.name)).toEqual(["Category", "Planned"]);
    expect(props.rows[0]!.cells.c1).toBe("Rent");
  });

  it("buildTableBlock creates a typed table block whose text tracks rows × columns", () => {
    const block = buildTableBlock("new", {
      columns: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
      rows: [{ id: "r1", cells: { a: "1", b: "2" } }],
    });
    expect(block).toMatchObject({ id: "new", type: "table", text: "table 1×2" });
  });

  it("addRow appends a row, filtering cells to known columns only", () => {
    const after = addRow(tableDoc(), "t", {
      rowId: "r2",
      cells: { c1: "Food", c2: "300", c_unknown: "ignored" },
    });
    const t = findBlock(after, "t");
    const props = t?.props as { rows: { id: string; cells: Record<string, string> }[] };
    expect(props.rows).toHaveLength(2);
    expect(props.rows[1]).toEqual({ id: "r2", cells: { c1: "Food", c2: "300" } });
    expect((props.rows[1] as unknown as { cells: Record<string, string> }).cells).not.toHaveProperty("c_unknown");
    // Outline text reflects new size.
    expect(t?.text).toBe("table 2×2 (Category, Planned)");
  });

  it("addRow throws when the target is missing or not a table", () => {
    expect(() => addRow(tableDoc(), "missing", { rowId: "r", cells: {} })).toThrow(/missing/);
    expect(() => addRow(tableDoc(), "h", { rowId: "r", cells: {} })).toThrow(/not a table/);
  });

  it("addColumn appends a column and seeds existing rows with empty cells", () => {
    const after = addColumn(tableDoc(), "t", { columnId: "c3", name: "Actual" });
    const t = findBlock(after, "t");
    const props = t?.props as {
      columns: { id: string; name: string }[];
      rows: { cells: Record<string, string> }[];
    };
    expect(props.columns.map((c) => c.name)).toEqual(["Category", "Planned", "Actual"]);
    expect(props.rows[0]!.cells).toEqual({ c1: "Rent", c2: "1000", c3: "" });
  });

  it("addColumn rejects a duplicate column id", () => {
    expect(() => addColumn(tableDoc(), "t", { columnId: "c1", name: "x" })).toThrow(/already exists/);
  });

  it("updateCell writes to exactly the targeted (rowId, columnId) cell", () => {
    const after = updateCell(tableDoc(), {
      tableId: "t",
      rowId: "r1",
      columnId: "c2",
      value: "1500",
    });
    const props = (findBlock(after, "t")?.props as { rows: { cells: Record<string, string> }[] });
    expect(props.rows[0]!.cells.c2).toBe("1500");
    expect(props.rows[0]!.cells.c1).toBe("Rent");
  });

  it("updateCell throws on unknown row / column / table ids", () => {
    expect(() => updateCell(tableDoc(), { tableId: "t", rowId: "missing", columnId: "c1", value: "x" })).toThrow(/row "missing"/);
    expect(() => updateCell(tableDoc(), { tableId: "t", rowId: "r1", columnId: "missing", value: "x" })).toThrow(/column "missing"/);
    expect(() => updateCell(tableDoc(), { tableId: "missing", rowId: "r1", columnId: "c1", value: "x" })).toThrow(/table "missing"/);
  });

  it("helpers do not mutate the input document", () => {
    const before = tableDoc();
    const snapshot = JSON.stringify(before);
    addRow(before, "t", { rowId: "r2", cells: { c1: "x", c2: "y" } });
    addColumn(before, "t", { columnId: "c3", name: "Actual" });
    updateCell(before, { tableId: "t", rowId: "r1", columnId: "c1", value: "changed" });
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});
