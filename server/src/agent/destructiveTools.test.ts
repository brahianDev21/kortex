// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — committed destructive actions map to the right soft-delete/move (SPEC §11.2).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "../db.js";
import { createPage, getPage, listTree } from "../pageRepo.js";
import { isDestructive, executeDestructive } from "./destructiveTools.js";

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

const inTree = async (id: string): Promise<boolean> => {
  const find = (nodes: Awaited<ReturnType<typeof listTree>>): boolean =>
    nodes.some((n) => n.id === id || find(n.children));
  return find(await listTree());
};

describe("destructiveTools", () => {
  it("classifies the gated tools", () => {
    expect(isDestructive("delete_page")).toBe(true);
    expect(isDestructive("bulk_delete")).toBe(true);
    expect(isDestructive("large_move")).toBe(true);
    expect(isDestructive("apply_edits")).toBe(false);
  });

  it("delete_page soft-deletes to trash (row kept, gone from the tree)", async () => {
    const page = await createPage({ title: "Doomed" });
    const res = await executeDestructive("delete_page", { pageId: page.id });
    expect(res.trashed).toBe(1);
    expect((await getPage(page.id))?.deletedAt).toBeInstanceOf(Date);
    expect(await inTree(page.id)).toBe(false);
  });

  it("bulk_delete soft-deletes several pages", async () => {
    const a = await createPage({ title: "A" });
    const b = await createPage({ title: "B" });
    const res = await executeDestructive("bulk_delete", { pageIds: [a.id, b.id] });
    expect(res.trashed).toBe(2);
  });

  it("large_move reparents a page", async () => {
    const parent = await createPage({ title: "Parent" });
    const child = await createPage({ title: "Child" });
    await executeDestructive("large_move", { pageId: child.id, parentId: parent.id });
    expect((await getPage(child.id))?.parentId).toBe(parent.id);
  });

  it("rejects a non-destructive tool", async () => {
    await expect(executeDestructive("apply_edits", {})).rejects.toThrow(/not a destructive tool/);
  });
});
