// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — reverse-diff history (page-revisions.feature, SPEC §6, §13).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { createPage, getPageContent } from "./pageRepo.js";
import {
  commitEdit,
  listRevisions,
  reconstructVersion,
  undo,
  pruneRevisions,
} from "./revisionRepo.js";
import type { Doc } from "./doc/types.js";

const v0: Doc = [{ id: "b_01", type: "paragraph", text: "version 0" }];
const v1: Doc = [{ id: "b_01", type: "paragraph", text: "version 1" }];
const v2: Doc = [
  { id: "b_01", type: "paragraph", text: "version 2" },
  { id: "b_02", type: "paragraph", text: "added at v2" },
];
const v3: Doc = [{ id: "b_01", type: "paragraph", text: "version 3" }];

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** A page at v0, then three edits → live content v3, with three recorded revisions. */
async function pageWithThreeEdits() {
  const page = await createPage({ title: "Budget", content: v0 });
  await commitEdit({ pageId: page.id, prev: v0, next: v1, author: "agent", summary: "e1" });
  await commitEdit({ pageId: page.id, prev: v1, next: v2, author: "user" });
  await commitEdit({ pageId: page.id, prev: v2, next: v3, author: "agent", summary: "e3" });
  return page;
}

describe("revisionRepo", () => {
  it("commitEdit updates content and records a reverse-diff revision with author + summary", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    await commitEdit({ pageId: page.id, prev: v0, next: v1, author: "agent", summary: "edit one" });

    expect(await getPageContent(page.id)).toEqual(v1);
    const [rev] = await listRevisions(page.id);
    expect(rev?.author).toBe("agent");
    expect(rev?.summary).toBe("edit one");
    // reverse diff, not a full snapshot: parses to a JSON-Patch op array
    const diff = JSON.parse(rev!.diff) as unknown[];
    expect(Array.isArray(diff)).toBe(true);
    expect(diff[0]).toHaveProperty("op");
  });

  it("records user edits with author 'user'", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    await commitEdit({ pageId: page.id, prev: v0, next: v1, author: "user" });
    expect((await listRevisions(page.id))[0]?.author).toBe("user");
  });

  it("reconstructs prior versions by walking reverse diffs backward from the live head", async () => {
    const page = await pageWithThreeEdits();
    expect(await reconstructVersion(page.id, 0)).toEqual(v3); // live
    expect(await reconstructVersion(page.id, 1)).toEqual(v2); // one edit ago
    expect(await reconstructVersion(page.id, 2)).toEqual(v1); // two edits ago
    expect(await reconstructVersion(page.id, 3)).toEqual(v0); // original
  });

  it("throws when stepping back further than recorded history", async () => {
    const page = await pageWithThreeEdits();
    await expect(reconstructVersion(page.id, 4)).rejects.toThrow(/cannot step back/);
  });

  it("undo restores the previous version and drops the newest revision", async () => {
    const page = await pageWithThreeEdits();
    const restored = await undo(page.id);
    expect(restored).toEqual(v2);
    expect(await getPageContent(page.id)).toEqual(v2);
    expect(await listRevisions(page.id)).toHaveLength(2);
    // history still reconstructs from the new head
    expect(await reconstructVersion(page.id, 2)).toEqual(v0);
  });

  it("undo returns null when there is nothing to undo", async () => {
    const page = await createPage({ title: "Empty", content: v0 });
    expect(await undo(page.id)).toBeNull();
  });

  it("prunes revisions older than 30 days from the oldest tail, keeping recent ones reconstructable", async () => {
    const page = await pageWithThreeEdits();
    // Age the oldest revision (v0→v1) past the cutoff.
    const [, , oldest] = await listRevisions(page.id); // newest-first: [e3, user, e1]
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await prisma.pageRevision.update({ where: { id: oldest!.id }, data: { createdAt: longAgo } });

    const pruned = await pruneRevisions(30);
    expect(pruned).toBe(1);
    expect(await listRevisions(page.id)).toHaveLength(2);
    // versions within the retained window still reconstruct
    expect(await reconstructVersion(page.id, 0)).toEqual(v3);
    expect(await reconstructVersion(page.id, 2)).toEqual(v1);
  });
});
