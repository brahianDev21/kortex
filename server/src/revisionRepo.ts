// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page history (SPEC §6, §7.2, §13). Every applied edit — agent or user — goes through `commitEdit`,
// which updates the live `Page.content` and records a reverse-diff `PageRevision` in one transaction.
// Prior versions reconstruct by walking those reverse diffs backward from the live head; undo pops the
// newest one; a 30-day prune drops the oldest tail (which never breaks newer reconstructions).
import type { PageRevision } from "@prisma/client";
import { prisma } from "./db.js";
import type { Doc } from "./doc/types.js";
import { reverseDiff, applyReverse, type Operation } from "./doc/revisionDiff.js";

export interface CommitEditInput {
  pageId: string;
  prev: Doc;
  next: Doc;
  author: "user" | "agent";
  agentProfileId?: string | null;
  summary?: string | null;
}

/**
 * Persist an edit: set `Page.content` to `next` and store the reverse diff (next → prev) as one
 * `PageRevision`, atomically. Returns the new revision id.
 */
export async function commitEdit(input: CommitEditInput): Promise<{ revisionId: string }> {
  const diff = JSON.stringify(reverseDiff(input.next, input.prev));
  const [, revision] = await prisma.$transaction([
    prisma.page.update({
      where: { id: input.pageId },
      data: { content: JSON.stringify(input.next) },
    }),
    prisma.pageRevision.create({
      data: {
        pageId: input.pageId,
        diff,
        author: input.author,
        agentProfileId: input.agentProfileId ?? null,
        summary: input.summary ?? null,
      },
    }),
  ]);
  return { revisionId: revision.id };
}

/** Revisions for a page, newest first (the order reconstruction walks). */
export async function listRevisions(pageId: string): Promise<PageRevision[]> {
  return prisma.pageRevision.findMany({
    where: { pageId },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Reconstruct the version `stepsBack` edits before the live content by folding reverse diffs backward
 * from the head. `stepsBack: 0` is the live content; throws if it exceeds the recorded history.
 */
export async function reconstructVersion(pageId: string, stepsBack: number): Promise<Doc> {
  const page = await prisma.page.findUnique({ where: { id: pageId } });
  if (!page) throw new Error(`reconstructVersion: page "${pageId}" not found`);

  let doc = JSON.parse(page.content) as Doc;
  if (stepsBack <= 0) return doc;

  const revisions = await listRevisions(pageId);
  if (stepsBack > revisions.length) {
    throw new Error(
      `reconstructVersion: only ${revisions.length} revision(s) exist, cannot step back ${stepsBack}`
    );
  }
  for (let i = 0; i < stepsBack; i++) {
    doc = applyReverse(doc, JSON.parse(revisions[i]!.diff) as Operation[]);
  }
  return doc;
}

/**
 * Undo the most recent edit: reconstruct the previous version, make it live, and drop the newest
 * revision (pop model). Returns the restored document, or null if there is nothing to undo.
 */
export async function undo(pageId: string): Promise<Doc | null> {
  const page = await prisma.page.findUnique({ where: { id: pageId } });
  if (!page) throw new Error(`undo: page "${pageId}" not found`);

  const [newest] = await listRevisions(pageId);
  if (!newest) return null;

  const liveDoc = JSON.parse(page.content) as Doc;
  const prevDoc = applyReverse(liveDoc, JSON.parse(newest.diff) as Operation[]);

  await prisma.$transaction([
    prisma.page.update({ where: { id: pageId }, data: { content: JSON.stringify(prevDoc) } }),
    prisma.pageRevision.delete({ where: { id: newest.id } }),
  ]);
  return prevDoc;
}

/** Drop revisions older than `cutoffDays` (oldest tail). Returns how many were pruned. */
export async function pruneRevisions(cutoffDays = 30): Promise<number> {
  const cutoff = new Date(Date.now() - cutoffDays * 24 * 60 * 60 * 1000);
  const result = await prisma.pageRevision.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return result.count;
}
