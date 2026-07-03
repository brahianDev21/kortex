// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — page persistence helpers.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import {
  createPage,
  getPage,
  getPageContent,
  listTree,
  updatePage,
  movePage,
  softDeletePage,
  listTrash,
  restorePage,
  type PageNode,
} from "./pageRepo.js";
import type { Doc } from "./doc/types.js";

const fixture: Doc = [
  { id: "b_01", type: "h1", text: "Expense categories" },
  { id: "b_02", type: "h2", text: "House" },
];

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("pageRepo", () => {
  it("creates a page with BlockNote content and reads it back parsed", async () => {
    const page = await createPage({ title: "Expenses", content: fixture });
    expect(page.id).toBeTruthy();
    const doc = await getPageContent(page.id);
    expect(doc).toEqual(fixture);
  });

  it("defaults new pages to an empty document", async () => {
    const page = await createPage({ title: "Empty" });
    expect(await getPageContent(page.id)).toEqual([]);
  });

  it("returns null content for a missing page", async () => {
    expect(await getPageContent("nope")).toBeNull();
    expect(await getPage("nope")).toBeNull();
  });
});

const findNode = (nodes: PageNode[], id: string): PageNode | undefined => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
};

describe("pageRepo tree (SPEC §7, §8.3)", () => {
  it("creates a top-level page with no parent", async () => {
    const page = await createPage({ title: "Projects" });
    expect(page.parentId).toBeNull();
    const tree = await listTree();
    expect(tree.map((n) => n.id)).toContain(page.id);
  });

  it("links a subpage to its parent and nests it in the tree", async () => {
    const finance = await createPage({ title: "Finance" });
    const invoices = await createPage({ title: "Invoices", parentId: finance.id });
    expect(invoices.parentId).toBe(finance.id);

    const tree = await listTree();
    const financeNode = tree.find((n) => n.id === finance.id);
    expect(financeNode?.children.map((c) => c.id)).toEqual([invoices.id]);
  });

  it("orders siblings by `order`", async () => {
    const a = await createPage({ title: "A", order: 2 });
    const b = await createPage({ title: "B", order: 1 });
    const tree = await listTree();
    const roots = tree.filter((n) => n.id === a.id || n.id === b.id);
    expect(roots.map((n) => n.id)).toEqual([b.id, a.id]);
  });

  it("updates title/icon/order", async () => {
    const page = await createPage({ title: "Old" });
    const updated = await updatePage(page.id, { title: "New", icon: "📁", order: 5 });
    expect(updated).toMatchObject({ title: "New", icon: "📁", order: 5 });
  });

  it("reparents a page with movePage", async () => {
    const finance = await createPage({ title: "Finance" });
    const projects = await createPage({ title: "Projects" });
    await movePage(projects.id, { parentId: finance.id });
    const tree = await listTree();
    expect(findNode(tree, finance.id)?.children.map((c) => c.id)).toContain(projects.id);
  });

  it("rejects a move that would create a cycle", async () => {
    const parent = await createPage({ title: "Parent" });
    const child = await createPage({ title: "Child", parentId: parent.id });
    await expect(movePage(parent.id, { parentId: child.id })).rejects.toThrow(/subtree/);
    await expect(movePage(parent.id, { parentId: parent.id })).rejects.toThrow(/subtree/);
  });

  it("soft-deletes a page and its subtree, hiding them from the tree", async () => {
    const parent = await createPage({ title: "Parent" });
    const child = await createPage({ title: "Child", parentId: parent.id });
    const count = await softDeletePage(parent.id);
    expect(count).toBe(2);

    const tree = await listTree();
    expect(findNode(tree, parent.id)).toBeUndefined();
    expect(findNode(tree, child.id)).toBeUndefined();
    // Still present in the DB (soft delete), with deletedAt set.
    expect((await getPage(child.id))?.deletedAt).toBeInstanceOf(Date);
  });

  it("lists trashed pages and hides them from the tree", async () => {
    const live = await createPage({ title: "Live" });
    const gone = await createPage({ title: "Gone" });
    await softDeletePage(gone.id);

    const trash = await listTrash();
    expect(trash.map((p) => p.id)).toEqual([gone.id]);
    expect(findNode(await listTree(), live.id)).toBeTruthy();
  });

  it("restores a page and its subtree from trash with content intact", async () => {
    const parent = await createPage({ title: "Parent", content: [{ id: "b1", type: "p", text: "hi" }] });
    const child = await createPage({ title: "Child", parentId: parent.id });
    await softDeletePage(parent.id);

    const restored = await restorePage(parent.id);
    expect(restored).toBe(2);

    const tree = await listTree();
    expect(findNode(tree, parent.id)).toBeTruthy();
    expect(findNode(tree, child.id)).toBeTruthy();
    expect(await getPageContent(parent.id)).toEqual([{ id: "b1", type: "p", text: "hi" }]);
    expect(await listTrash()).toHaveLength(0);
  });
});
