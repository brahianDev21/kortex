// SPDX-License-Identifier: AGPL-3.0-or-later
// The agent-document editing contract (agent-block-editing.feature, SPEC §7.2): discover-before-edit
// guardrail, ID-anchored transactional apply + one PageRevision, section lock, interrupt.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "../db.js";
import { createPage, getPageContent } from "../pageRepo.js";
import { EditController, BatchRejected } from "./editController.js";
import { findBlock } from "../doc/document.js";
import type { BlockOp, Doc } from "../doc/types.js";

const fixture = (): Doc => [
  { id: "b_01", type: "h1", text: "Expense categories" },
  { id: "b_02", type: "h2", text: "House" },
  { id: "b_03", type: "table", text: "Category, Planned, Actual" },
  { id: "b_04", type: "paragraph", text: "Rent is the largest monthly cost" },
  {
    id: "b_05",
    type: "toggle",
    text: "Notes",
    children: [{ id: "b_05a", type: "paragraph", text: "note" }],
  },
  { id: "b_06", type: "paragraph", text: "Rent is the largest recurring cost" },
];

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("discover-before-edit guardrail (SPEC §7.2)", () => {
  const editOps: BlockOp[] = [
    { kind: "update_block", id: "b_04", patch: { text: "x" } },
    { kind: "delete_block", id: "b_04" },
    { kind: "move_block", id: "b_04", anchorId: "b_01", position: "after" },
  ];
  it.each(editOps)("rejects $kind on an unread block", (op) => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    expect(() => ctrl.applyBatchInMemory([op])).toThrow(BatchRejected);
    // no change written
    expect(findBlock(ctrl.getDoc(), "b_04")?.text).toBe("Rent is the largest monthly cost");
  });

  it("permits editing a block once it has been read this turn", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    ctrl.readBlock("b_04");
    ctrl.applyBatchInMemory([{ kind: "update_block", id: "b_04", patch: { text: "updated" } }]);
    expect(findBlock(ctrl.getDoc(), "b_04")?.text).toBe("updated");
  });

  it("does not carry read permission across turns", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    ctrl.readBlock("b_04");
    ctrl.beginTurn(); // new turn
    expect(() =>
      ctrl.applyBatchInMemory([{ kind: "update_block", id: "b_04", patch: { text: "x" } }])
    ).toThrow(BatchRejected);
  });

  it("targets the correct block among near-duplicates", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    ctrl.readBlock("b_06");
    ctrl.applyBatchInMemory([{ kind: "update_block", id: "b_06", patch: { text: "ONLY 06" } }]);
    expect(findBlock(ctrl.getDoc(), "b_06")?.text).toBe("ONLY 06");
    expect(findBlock(ctrl.getDoc(), "b_04")?.text).toBe("Rent is the largest monthly cost");
  });
});

describe("read_block miss returns a recovery hint, not a dead end", () => {
  it("on an empty page, points at anchorId: null / create_table and says no read is needed", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([]);
    ctrl.beginTurn();
    expect(() => ctrl.readBlock("to-do")).toThrow(/not found/);
    try {
      ctrl.readBlock("to-do");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain(`block "to-do" not found`);
      expect(message).toMatch(/empty/i);
      expect(message).toContain("anchorId: null");
      expect(message).toContain("create_table");
    }
  });

  it("on a populated page, lists the existing block ids", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    try {
      ctrl.readBlock("nope");
      throw new Error("expected readBlock to throw");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain(`block "nope" not found`);
      // Names the real ids so the model can pick a valid anchor instead of guessing again.
      expect(message).toContain("b_01");
      expect(message).toContain("b_06");
    }
  });
});

describe("transactional apply + PageRevision (SPEC §7.2)", () => {
  it("applies a read+edit and records a PageRevision authored by the agent", async () => {
    const page = await createPage({ title: "Expenses", content: fixture() });
    const ctrl = new EditController({ agentProfileId: "finance" });
    await ctrl.load(page.id);
    ctrl.beginTurn();
    ctrl.readBlock("b_04");
    await ctrl.applyBatch(page.id, [{ kind: "update_block", id: "b_04", patch: { text: "edited" } }], {
      summary: "update rent note",
    });
    expect(findBlock((await getPageContent(page.id))!, "b_04")?.text).toBe("edited");
    const rev = await prisma.pageRevision.findFirst({ where: { pageId: page.id } });
    expect(rev).toMatchObject({ author: "agent", agentProfileId: "finance", summary: "update rent note" });
  });

  it("applies a valid batch as ONE transaction with a single revision", async () => {
    const page = await createPage({ content: fixture() });
    const ctrl = new EditController();
    await ctrl.load(page.id);
    ctrl.beginTurn();
    ctrl.readBlock("b_02");
    ctrl.readBlock("b_03");
    await ctrl.applyBatch(page.id, [
      { kind: "update_block", id: "b_02", patch: { text: "Household" } },
      { kind: "update_block", id: "b_03", patch: { text: "Category, Planned, Actual, Notes" } },
    ]);
    const doc = (await getPageContent(page.id))!;
    expect(findBlock(doc, "b_02")?.text).toBe("Household");
    expect(findBlock(doc, "b_03")?.text).toBe("Category, Planned, Actual, Notes");
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(1);
  });

  it("rejects the whole batch on an invalid op — page unchanged, no revision", async () => {
    const page = await createPage({ content: fixture() });
    const before = await getPageContent(page.id);
    const ctrl = new EditController();
    await ctrl.load(page.id);
    ctrl.beginTurn();
    ctrl.readBlock("b_02");
    await expect(
      ctrl.applyBatch(page.id, [
        { kind: "update_block", id: "b_02", patch: { text: "Household" } },
        { kind: "update_block", id: "b_99", patch: { text: "ghost" } }, // non-existent
      ])
    ).rejects.toBeInstanceOf(BatchRejected);
    expect(await getPageContent(page.id)).toEqual(before);
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });
});

describe("section lock + interrupt (SPEC §7.2)", () => {
  it("locks a heading's section read-only for the user, with an indicator", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.lockSection("b_02"); // "House" (h2) → itself + following content to end
    expect(ctrl.isLocked()).toBe(true);
    expect(ctrl.lockIndicator()).toBe("b_02");
    expect(ctrl.canUserEdit("b_03")).toBe(false);
    expect(ctrl.canUserEdit("b_05a")).toBe(false); // nested descendant locked too
    expect(ctrl.canUserEdit("b_01")).toBe(true); // outside the section
  });

  it("ends a section at the next same-or-higher heading", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([
      { id: "s", type: "h2", text: "Section" },
      { id: "p", type: "paragraph", text: "body" },
      { id: "n", type: "h1", text: "Next" },
    ]);
    ctrl.lockSection("s");
    expect(ctrl.canUserEdit("p")).toBe(false);
    expect(ctrl.canUserEdit("n")).toBe(true); // higher-level heading starts a new section
  });

  it("interrupt halts the agent and releases the lock (atomic apply → no partial state)", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.lockSection("b_02");
    const status = ctrl.interrupt();
    expect(ctrl.interrupted).toBe(true);
    expect(ctrl.isLocked()).toBe(false);
    expect(ctrl.canUserEdit("b_03")).toBe(true);
    expect(status.rolledBack).toBe(false);
  });
});

// --- Structured tables (SPEC §7.1 — Phase 2) -------------------------------
// The contract for table ops inside apply_edits: create_table anchors like an insert (anchor must exist,
// no read required for the brand-new table), add_row / add_column / update_cell inherit the
// discover-before-edit rule on the target table, and the whole batch is still atomic — one batch, one
// revision, all-or-nothing.

describe("null anchor writes into an empty page (root append / prepend)", () => {
  it("insert_block with anchorId:null into an empty doc — position 'after' appends", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([]); // EMPTY page
    ctrl.beginTurn();
    ctrl.applyBatchInMemory([
      { kind: "insert_block", block: { id: "h", type: "h1", text: "Title" }, anchorId: null, position: "after" },
      { kind: "insert_block", block: { id: "p", type: "paragraph", text: "Body" }, anchorId: null, position: "after" },
    ]);
    expect(ctrl.getDoc().map((b) => b.id)).toEqual(["h", "p"]);
  });

  it("insert_block with anchorId:null into an empty doc — position 'before' prepends", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([]);
    ctrl.beginTurn();
    ctrl.applyBatchInMemory([
      { kind: "insert_block", block: { id: "first", type: "paragraph", text: "1" }, anchorId: null, position: "before" },
      { kind: "insert_block", block: { id: "second", type: "paragraph", text: "2" }, anchorId: null, position: "before" },
    ]);
    expect(ctrl.getDoc().map((b) => b.id)).toEqual(["second", "first"]);
  });

  it("create_table with anchorId:null into an empty doc creates a root-level table", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([]);
    ctrl.beginTurn();
    ctrl.applyBatchInMemory([
      {
        kind: "create_table",
        blockId: "t_new",
        anchorId: null,
        position: "after",
        props: {
          columns: [{ id: "c1", name: "Item" }],
          rows: [{ id: "r1", cells: { c1: "x" } }],
        },
      },
    ]);
    const doc = ctrl.getDoc();
    expect(doc).toHaveLength(1);
    expect(doc[0]?.id).toBe("t_new");
    expect(doc[0]?.type).toBe("table");
  });

  it("create_table with anchorId:null prepends to root when position is 'before'", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([{ id: "h", type: "h1", text: "Existing" }]);
    ctrl.beginTurn();
    ctrl.applyBatchInMemory([
      {
        kind: "create_table",
        blockId: "t_first",
        anchorId: null,
        position: "before",
        props: { columns: [{ id: "c1", name: "A" }], rows: [] },
      },
    ]);
    expect(ctrl.getDoc().map((b) => b.id)).toEqual(["t_first", "h"]);
  });

  it("preserves batch atomicity — a mixed batch with a bad op still rolls everything back", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([]); // empty
    ctrl.beginTurn();
    expect(() =>
      ctrl.applyBatchInMemory([
        // good: append a heading to the empty root
        { kind: "insert_block", block: { id: "h", type: "h1", text: "Title" }, anchorId: null, position: "after" },
        // bad: targets a non-existent block in a non-empty doc — would throw on validate
        { kind: "update_block", id: "ghost", patch: { text: "x" } },
      ])
    ).toThrow(BatchRejected);
    // Nothing applied — atomic batch.
    expect(ctrl.getDoc()).toEqual([]);
  });

  it("guardrail still rejects update_block on an unread id when other ops pass (null anchor)", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([{ id: "only", type: "paragraph", text: "x" }]);
    ctrl.beginTurn();
    expect(() =>
      ctrl.applyBatchInMemory([
        // valid: append a brand-new block via null anchor
        { kind: "insert_block", block: { id: "new", type: "paragraph", text: "n" }, anchorId: null, position: "after" },
        // invalid: update_block on an unread id — guardrail still fires
        { kind: "update_block", id: "only", patch: { text: "edited" } },
      ])
    ).toThrow(/not read this turn/);
    // The insert is rolled back along with the failed op — atomicity preserved.
    expect(ctrl.getDoc()).toEqual([{ id: "only", type: "paragraph", text: "x" }]);
  });

  it("move_block still requires a real anchor (root-relative moves are out of scope)", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([{ id: "a", type: "paragraph", text: "a" }]);
    ctrl.beginTurn();
    ctrl.readBlock("a");
    expect(() =>
      // anchorId:null is type-rejected at compile time and semantically disallowed — guardrail throws.
      ctrl.applyBatchInMemory([
        { kind: "move_block", id: "a", anchorId: null as unknown as string, position: "after" },
      ])
    ).toThrow();
  });
});

describe("structured tables via apply_edits (SPEC §7.1)", () => {
  it("create_table + add_row + add_column compose into one batch and one revision", async () => {
    const page = await createPage({ content: fixture() });
    const ctrl = new EditController({ agentProfileId: "finance" });
    await ctrl.load(page.id);
    ctrl.beginTurn();

    // create_table needs an anchor (b_02 already exists) and NO read of the new table id. The
    // `create_table` op itself satisfies discover-before-edit for subsequent ops on the same blockId in
    // this batch (the model "discovered" the table by composing it).
    ctrl.readBlock("b_02");

    await ctrl.applyBatch(
      page.id,
      [
        {
          kind: "create_table",
          blockId: "b_new",
          anchorId: "b_02",
          position: "after",
          props: {
            columns: [
              { id: "c1", name: "Item" },
              { id: "c2", name: "Cost" },
            ],
            rows: [{ id: "r1", cells: { c1: "Rent", c2: "1000" } }],
          },
        },
        { kind: "add_row", id: "b_new", cells: { c1: "Food", c2: "300", c_unknown: "ignored" } },
      ],
      { summary: "create budget table" }
    );

    const doc = (await getPageContent(page.id))!;
    const newTable = findBlock(doc, "b_new");
    expect(newTable?.type).toBe("table");
    const props = newTable?.props as {
      columns: { id: string; name: string }[];
      rows: { cells: Record<string, string> }[];
    };
    expect(props.columns.map((c) => c.name)).toEqual(["Item", "Cost"]);
    expect(props.rows[0]?.cells).toEqual({ c1: "Rent", c2: "1000" });
    // Cells for unknown columns are filtered out — add_row never widens the schema.
    expect(props.rows[1]?.cells).toEqual({ c1: "Food", c2: "300" });

    // Exactly one PageRevision for the whole batch.
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(1);
  });

  it("add_column requires the target table to be read this turn (discover-before-edit)", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    expect(() =>
      ctrl.applyBatchInMemory([{ kind: "add_column", id: "b_03", name: "Notes" }])
    ).toThrow(/not read this turn/);
    // Page unchanged.
    const block = findBlock(ctrl.getDoc(), "b_03");
    expect(block?.type).toBe("table");
  });

  it("update_cell respects discover-before-edit on the table, then applies atomically", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([
      {
        id: "t",
        type: "table",
        props: {
          columns: [{ id: "c1", name: "A" }],
          rows: [{ id: "r1", cells: { c1: "old" } }],
        },
        text: "table 1×1 (A)",
      },
    ]);
    ctrl.beginTurn();
    ctrl.readBlock("t");
    ctrl.applyBatchInMemory([
      { kind: "update_cell", tableId: "t", rowId: "r1", columnId: "c1", value: "new" },
    ]);
    const props = (findBlock(ctrl.getDoc(), "t")?.props as { rows: { cells: Record<string, string> }[] });
    expect(props.rows[0]!.cells.c1).toBe("new");
  });

  it("rejects the whole table batch when one op targets a missing row id", () => {
    const ctrl = new EditController();
    ctrl.loadDoc([
      {
        id: "t",
        type: "table",
        props: {
          columns: [{ id: "c1", name: "A" }],
          rows: [{ id: "r1", cells: { c1: "old" } }],
        },
        text: "table 1×1 (A)",
      },
    ]);
    ctrl.beginTurn();
    ctrl.readBlock("t");
    expect(() =>
      ctrl.applyBatchInMemory([
        { kind: "update_cell", tableId: "t", rowId: "r1", columnId: "c1", value: "ok" },
        { kind: "update_cell", tableId: "t", rowId: "r_missing", columnId: "c1", value: "bad" },
      ])
    ).toThrow(BatchRejected);
    // No change committed — atomic apply.
    const props = (findBlock(ctrl.getDoc(), "t")?.props as { rows: { cells: Record<string, string> }[] });
    expect(props.rows[0]!.cells.c1).toBe("old");
  });

  it("create_table rejects an anchor that does not exist", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    expect(() =>
      ctrl.applyBatchInMemory([
        {
          kind: "create_table",
          blockId: "b_new",
          anchorId: "b_missing",
          position: "after",
          props: { columns: [{ id: "c1", name: "A" }], rows: [] },
        },
      ])
    ).toThrow(/anchor block "b_missing" not found/);
  });

  it("create_table rejects a duplicate blockId (no silent overwrite)", () => {
    const ctrl = new EditController();
    ctrl.loadDoc(fixture());
    ctrl.beginTurn();
    expect(() =>
      ctrl.applyBatchInMemory([
        {
          kind: "create_table",
          blockId: "b_04", // already exists
          anchorId: "b_02",
          position: "after",
          props: { columns: [{ id: "c1", name: "A" }], rows: [] },
        },
      ])
    ).toThrow(/already exists/);
  });
});
