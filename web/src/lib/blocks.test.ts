// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { blockNoteToDoc, docToBlockNote, inlineToPlain, type BNBlock, type Doc } from "./blocks";

const bnHeading: BNBlock = {
  id: "b1",
  type: "heading",
  props: { level: 2 },
  content: [{ type: "text", text: "Budget", styles: {} }],
};
const bnRich: BNBlock = {
  id: "b2",
  type: "paragraph",
  props: {},
  content: [
    { type: "text", text: "Rent is ", styles: {} },
    { type: "text", text: "large", styles: { bold: true } },
  ],
};

describe("blockNoteToDoc", () => {
  it("writes coarse type + plaintext text, and stashes the native block", () => {
    const doc = blockNoteToDoc([bnHeading, bnRich]);
    expect(doc[0]).toMatchObject({ id: "b1", type: "h2", text: "Budget" });
    expect(doc[1]).toMatchObject({ id: "b2", type: "paragraph", text: "Rent is large" });
    // native block is stashed for full-fidelity round-trip
    expect((doc[1]!.props as { bnType: string }).bnType).toBe("paragraph");
    expect((doc[0]!.props as { bnProps: { level: number } }).bnProps.level).toBe(2);
  });
});

describe("round-trip fidelity", () => {
  it("BlockNote → Doc → BlockNote preserves id, type, and styled inline content", () => {
    const back = docToBlockNote(blockNoteToDoc([bnHeading, bnRich]));
    expect(back[0]).toMatchObject({ id: "b1", type: "heading", props: { level: 2 } });
    expect(back[1]!.content).toEqual(bnRich.content); // bold styling survives
  });

  it("recurses into children", () => {
    const nested: BNBlock = {
      id: "p",
      type: "bulletListItem",
      content: [{ type: "text", text: "parent", styles: {} }],
      children: [{ id: "c", type: "paragraph", content: [{ type: "text", text: "child", styles: {} }] }],
    };
    const doc = blockNoteToDoc([nested]);
    expect(doc[0]!.type).toBe("bullet");
    expect(doc[0]!.children?.[0]).toMatchObject({ id: "c", text: "child" });
    const back = docToBlockNote(doc);
    expect(back[0]!.type).toBe("bulletListItem");
    expect(back[0]!.children?.[0]?.id).toBe("c");
  });
});

describe("agent edits win over a stale stash", () => {
  it("rebuilds from text (dropping stale styling) when text diverges from the stash", () => {
    // Simulate: user saved a bold paragraph, then the agent rewrote its text via update_block.
    const doc: Doc = blockNoteToDoc([bnRich]);
    doc[0]!.text = "Rent is now the largest cost"; // agent changed text, stash.inline is now stale
    const back = docToBlockNote(doc);
    expect(inlineToPlain(back[0]!.content)).toBe("Rent is now the largest cost");
    // it fell back to a single plain text run, not the stale two-run bold content
    expect((back[0]!.content as Array<{ text: string }>).length).toBe(1);
  });
});

describe("agent-authored block with no stash", () => {
  it("maps a coarse Doc block to a BlockNote block from text alone", () => {
    const doc: Doc = [{ id: "a", type: "h1", text: "Overview" }];
    const back = docToBlockNote(doc);
    expect(back[0]).toMatchObject({ id: "a", type: "heading", props: { level: 1 } });
    expect(inlineToPlain(back[0]!.content)).toBe("Overview");
  });

  it("maps an empty doc to an empty block array", () => {
    expect(docToBlockNote([])).toEqual([]);
  });
});

// --- Structured tables (SPEC §7.1 — Phase 2) -------------------------------
// An agent-built table reaches the web as a Doc block of `type: "table"` with a `props.columns` /
// `props.rows` payload. There is no `bnType` stash (the agent never went through BlockNote), so the fidelity
// path doesn't apply — the table branch in `docToBlockNote` must rebuild a BlockNote `TableContent` from
// the canonical Doc shape so the editor renders rows × columns of cells.

describe("Doc-table → BlockNote (SPEC §7.1, §8)", () => {
  it("renders an agent-authored table (no stash) as a BlockNote table with rows of cells", () => {
    const doc: Doc = [
      {
        id: "t",
        type: "table",
        text: "table 2×2 (Item, Cost)",
        props: {
          columns: [
            { id: "c1", name: "Item" },
            { id: "c2", name: "Cost" },
          ],
          rows: [
            { id: "r1", cells: { c1: "Rent", c2: "1000" } },
            { id: "r2", cells: { c1: "Food", c2: "300" } },
          ],
        },
      },
    ];
    const [block] = docToBlockNote(doc);
    expect(block?.type).toBe("table");
    expect(block?.id).toBe("t");
    // BlockNote TableContent shape: rows of cells, each cell is an array of inlines.
    const content = block?.content as {
      type: string;
      columnWidths: unknown[];
      rows: { cells: unknown[][] }[];
    };
    expect(content.type).toBe("tableContent");
    expect(content.columnWidths).toHaveLength(2);
    expect(content.rows).toHaveLength(2);
    expect(inlineToPlain(content.rows[0]!.cells[0])).toBe("Rent");
    expect(inlineToPlain(content.rows[1]!.cells[1])).toBe("300");
  });

  it("renders a header-row bolding so the column titles stand out from data rows", () => {
    const doc: Doc = [
      {
        id: "t",
        type: "table",
        text: "table 1×1",
        props: {
          columns: [{ id: "c1", name: "Name" }],
          rows: [{ id: "r1", cells: { c1: "Ada" } }],
        },
      },
    ];
    const [block] = docToBlockNote(doc);
    // cells[0] is the first cell = an array of inlines; cells[0][0] is the first inline node.
    const content = block?.content as { rows: { cells: { styles: Record<string, unknown> }[][] }[] };
    expect(content.rows[0]!.cells[0]![0]!.styles).toMatchObject({ bold: true });
  });

  it("fills missing cells with empty inlines (no `undefined` slips into BlockNote)", () => {
    const doc: Doc = [
      {
        id: "t",
        type: "table",
        text: "table 1×1",
        props: {
          columns: [{ id: "c1", name: "A" }],
          rows: [{ id: "r1", cells: {} }],
        },
      },
    ];
    const [block] = docToBlockNote(doc);
    const content = block?.content as { rows: { cells: unknown[][] }[] };
    expect(content.rows[0]!.cells).toHaveLength(1);
    expect(content.rows[0]!.cells[0]).toEqual([]);
  });

  it("round-trips an agent-built Doc table back to the same BlockNote shape on reload", () => {
    // The agent creates a table via `create_table` and writes the Doc props directly into Page.content.
    // On reload we re-derive the BlockNote table content from those props. No BlockNote stash needed.
    const doc: Doc = [
      {
        id: "t",
        type: "table",
        text: "table 2×2",
        props: {
          columns: [
            { id: "c1", name: "A" },
            { id: "c2", name: "B" },
          ],
          rows: [
            { id: "r1", cells: { c1: "x", c2: "y" } },
            { id: "r2", cells: { c1: "p", c2: "q" } },
          ],
        },
      },
    ];
    const [block] = docToBlockNote(doc);
    expect(block).toMatchObject({ id: "t", type: "table" });
    const content = block?.content as { rows: { cells: unknown[][] }[] };
    expect(content.rows).toHaveLength(2);
    expect(inlineToPlain(content.rows[0]!.cells[0])).toBe("x");
    expect(inlineToPlain(content.rows[1]!.cells[1])).toBe("q");
    // Same shape on a second reload (deterministic round-trip).
    expect(docToBlockNote(doc)).toEqual(docToBlockNote(doc));
  });
});

// --- pageLink (§7) ---------------------------------------------------------
// The agent (`create_subpage`) and the editor's "New subpage" item write the same block shape. Its
// identity lives in FLAT props, not in the `bnProps` stash, so `pageId` survives a save/load cycle.

describe("pageLink round-trip", () => {
  const agentWritten: Doc = [
    { id: "p2__link", type: "pageLink", text: "Workouts", props: { pageId: "p2", title: "Workouts" } },
  ];

  it("loads an agent-written pageLink into a BlockNote block with flat props", () => {
    const [block] = docToBlockNote(agentWritten);
    expect(block).toMatchObject({
      id: "p2__link",
      type: "pageLink",
      props: { pageId: "p2", title: "Workouts" },
    });
  });

  it("survives a save/load cycle without burying pageId in the stash", () => {
    const bn = docToBlockNote(agentWritten);
    const saved = blockNoteToDoc(bn as BNBlock[]);

    expect(saved[0]!.props).toEqual({ pageId: "p2", title: "Workouts" });
    expect(saved[0]!.props).not.toHaveProperty("bnProps");
    // `text` mirrors the title so the agent's outline names the link instead of showing a blank row.
    expect(saved[0]!.text).toBe("Workouts");

    // And a second cycle is stable.
    expect(blockNoteToDoc(docToBlockNote(saved) as BNBlock[])).toEqual(saved);
  });

  it("falls back to `text` for the title when props lost it", () => {
    const [block] = docToBlockNote([
      { id: "l1", type: "pageLink", text: "Renamed", props: { pageId: "p9" } },
    ]);
    expect(block!.props).toEqual({ pageId: "p9", title: "Renamed" });
  });

  it("degrades to an empty pageId rather than throwing on a malformed block", () => {
    const [block] = docToBlockNote([{ id: "l1", type: "pageLink" }]);
    expect(block!.props).toEqual({ pageId: "", title: "Untitled" });
  });
});

// --- taskDatabase ----------------------------------------------------------
// Like pageLink, it round-trips FLAT: its only state is `dbType` (the tasks live in the global /tasks
// store, not in Page.content). `text` mirrors the type so the agent's outline names it.

describe("taskDatabase round-trip", () => {
  it("survives a save/load cycle preserving dbType, with a mirrored text label", () => {
    const bn: BNBlock[] = [{ id: "td1", type: "taskDatabase", props: { dbType: "general" } }];
    const saved = blockNoteToDoc(bn);
    expect(saved[0]).toMatchObject({
      id: "td1",
      type: "taskDatabase",
      text: "Task database (general)",
      props: { dbType: "general" },
    });
    expect(saved[0]!.props).not.toHaveProperty("bnProps");

    const back = docToBlockNote(saved);
    expect(back[0]).toMatchObject({ id: "td1", type: "taskDatabase", props: { dbType: "general" } });
    // Second cycle is stable.
    expect(blockNoteToDoc(docToBlockNote(saved) as BNBlock[])).toEqual(saved);
  });

  it("defaults dbType to 'general' when missing or blank", () => {
    const [fromEmpty] = docToBlockNote([{ id: "td2", type: "taskDatabase" }]);
    expect(fromEmpty!.props).toEqual({ dbType: "general" });
    const saved = blockNoteToDoc([{ id: "td3", type: "taskDatabase", props: { dbType: "" } }]);
    expect(saved[0]!.props).toEqual({ dbType: "general" });
  });
});

// --- gymRoutine ----------------------------------------------------------
// Like pageLink + taskDatabase, `gymRoutine` round-trips FLAT — its rows live inside the block's
// `props.rows`. `text` mirrors a per-day breakdown so the agent's outline shows what's inside
// without having to parse JSON.

describe("gymRoutine round-trip", () => {
  const sampleRows = [
    { id: "r1", name: "Bench press", sets: "3", reps: "5-8", rest: "3 min", notes: "", day: "Push 1" },
    { id: "r2", name: "Skull crusher z bar", sets: "4", reps: "10-12", rest: "2 min", notes: "", day: "Push 1" },
    { id: "r3", name: "Pull-ups", sets: "4", reps: "8-10", rest: "2 min", notes: "", day: "Pull 1" },
  ];

  it("survives a save/load cycle preserving rows, with a mirrored text label", () => {
    const bn: BNBlock[] = [{ id: "g1", type: "gymRoutine", props: { rows: sampleRows } }];
    const saved = blockNoteToDoc(bn);
    expect(saved[0]).toMatchObject({ id: "g1", type: "gymRoutine" });
    expect(saved[0]!.props).toEqual({ rows: sampleRows });
    expect(saved[0]!.props).not.toHaveProperty("bnProps");
    expect(saved[0]!.text).toMatch(/^Gym routine · 3 exercises · /);
    expect(saved[0]!.text).toContain("Push 1 (2)");
    expect(saved[0]!.text).toContain("Pull 1 (1)");

    const back = docToBlockNote(saved);
    expect(back[0]).toMatchObject({ id: "g1", type: "gymRoutine" });
    expect(back[0]!.props).toEqual({ rows: sampleRows });

    // Second cycle is stable (no agent-edit-vs-stash fallback fires).
    expect(blockNoteToDoc(docToBlockNote(saved) as BNBlock[])).toEqual(saved);
  });

  it("rebuilds an empty-row block as still-empty rows (no throw, no undefined)", () => {
    const [fromDoc] = docToBlockNote([{ id: "g2", type: "gymRoutine", props: { rows: [] } }]);
    expect(fromDoc?.type).toBe("gymRoutine");
    expect(fromDoc?.props).toEqual({ rows: [] });
  });

  it("drops malformed rows silently rather than letting them reach the renderer", () => {
    const bn: BNBlock[] = [
      {
        id: "g3",
        type: "gymRoutine",
        // row 1 missing `id` (dropped), row 2's `sets` is a number not a string (kept, `sets` empty),
        // row 3 has an extra unknown field (dropped on save by the JSON shape).
        props: { rows: [
          { name: "no id" },
          { id: "valid", name: "Bench", sets: 5, reps: "5-8", rest: "3 min", notes: "", day: "Push 1" },
          { id: "ok", name: "Skull", sets: "4", reps: "10-12", rest: "2 min", notes: "", day: "Push 1", extra: "ignored" },
        ] },
      },
    ];
    const saved = blockNoteToDoc(bn);
    const rows = (saved[0]!.props as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows).toHaveLength(2);
    // The shape contract: only fields we know about, with the right types.
    expect(rows[0]).toEqual({
      id: "valid",
      name: "Bench",
      sets: "",                 // numeric `5` got dropped (not coerced) — strings only
      reps: "5-8",
      rest: "3 min",
      notes: "",
      day: "Push 1",
    });
    expect(rows[1]).toEqual({
      id: "ok",
      name: "Skull",
      sets: "4",
      reps: "10-12",
      rest: "2 min",
      notes: "",
      day: "Push 1",
    });
  });

  it("handles a block whose rows prop is missing or non-array", () => {
    const [fromMissing] = docToBlockNote([{ id: "g4", type: "gymRoutine" }]);
    expect(fromMissing!.props).toEqual({ rows: [] });

    const [fromJunk] = docToBlockNote([{ id: "g5", type: "gymRoutine", props: { rows: "nope" } }]);
    expect(fromJunk!.props).toEqual({ rows: [] });
  });

  it("text label for an empty block is the empty-state phrase", () => {
    const saved = blockNoteToDoc([{ id: "g6", type: "gymRoutine", props: { rows: [] } }]);
    expect(saved[0]!.text).toBe("Gym routine · empty");
  });
});
