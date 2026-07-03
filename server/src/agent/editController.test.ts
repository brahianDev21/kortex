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
