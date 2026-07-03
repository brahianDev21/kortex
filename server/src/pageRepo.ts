// SPDX-License-Identifier: AGPL-3.0-or-later
// Page persistence helpers (SPEC §6, §7 subpage rule, §8.3). `content` is stored as BlockNote JSON text;
// these helpers handle (de)serialization. Pages form a tree via `parentId` and soft-delete via
// `deletedAt` (trash). The transactional edit-apply lives in EditController.
import type { Page } from "@prisma/client";
import { prisma } from "./db.js";
import type { Doc } from "./doc/types.js";

/** A page plus its nested, non-trashed children (the shape `listTree` returns). */
export type PageNode = Page & { children: PageNode[] };

export async function createPage(input: {
  title?: string;
  content?: Doc;
  parentId?: string | null;
  agentProfileId?: string | null;
  icon?: string | null;
  order?: number;
}): Promise<Page> {
  return prisma.page.create({
    data: {
      title: input.title ?? "Untitled",
      content: JSON.stringify(input.content ?? []),
      parentId: input.parentId ?? null,
      agentProfileId: input.agentProfileId ?? null,
      icon: input.icon ?? null,
      order: input.order ?? 0,
    },
  });
}

export async function getPage(id: string): Promise<Page | null> {
  return prisma.page.findUnique({ where: { id } });
}

export async function getPageContent(id: string): Promise<Doc | null> {
  const page = await prisma.page.findUnique({ where: { id } });
  if (!page) return null;
  return JSON.parse(page.content) as Doc;
}

/**
 * The workspace page tree: all non-trashed pages assembled into nested `children`, roots first, each
 * level ordered by `order` then `createdAt`. Single query + in-memory assembly (SPEC §8.3).
 */
export async function listTree(): Promise<PageNode[]> {
  const pages = await prisma.page.findMany({
    where: { deletedAt: null },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
  });

  const byId = new Map<string, PageNode>();
  for (const page of pages) byId.set(page.id, { ...page, children: [] });

  const roots: PageNode[] = [];
  for (const node of byId.values()) {
    // A page whose parent is missing or trashed surfaces at the root so it never disappears.
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export async function updatePage(
  id: string,
  patch: { title?: string; icon?: string | null; order?: number }
): Promise<Page> {
  return prisma.page.update({ where: { id }, data: patch });
}

/**
 * Reparent (and optionally reorder) a page. Rejects a move that would create a cycle — into itself or
 * into one of its own descendants.
 */
export async function movePage(
  id: string,
  target: { parentId: string | null; order?: number }
): Promise<Page> {
  if (target.parentId !== null) {
    if (target.parentId === id || (await isDescendant(target.parentId, id))) {
      throw new Error(`movePage: cannot move "${id}" into its own subtree`);
    }
  }
  const data: { parentId: string | null; order?: number } = { parentId: target.parentId };
  if (target.order !== undefined) data.order = target.order;
  return prisma.page.update({ where: { id }, data });
}

/**
 * Soft-delete a page and its whole subtree into the trash (SPEC §6). Already-trashed descendants keep
 * their original `deletedAt`.
 */
export async function softDeletePage(id: string): Promise<number> {
  const ids = await subtreeIds(id);
  const now = new Date();
  const result = await prisma.page.updateMany({
    where: { id: { in: ids }, deletedAt: null },
    data: { deletedAt: now },
  });
  return result.count;
}

/** Trashed pages (soft-deleted), most-recently-deleted first (SPEC §8.3). */
export async function listTrash(): Promise<Page[]> {
  return prisma.page.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
  });
}

/**
 * Restore a page (and any still-trashed descendants) from the trash — clears `deletedAt` so it reappears
 * in the tree with its content intact (SPEC §8.3, §13).
 */
export async function restorePage(id: string): Promise<number> {
  const ids = await trashedSubtreeIds(id);
  const result = await prisma.page.updateMany({
    where: { id: { in: ids }, deletedAt: { not: null } },
    data: { deletedAt: null },
  });
  return result.count;
}

/** Is `candidateId` a descendant of `ancestorId`? Walks parent links upward from the candidate. */
async function isDescendant(candidateId: string, ancestorId: string): Promise<boolean> {
  let current = await prisma.page.findUnique({
    where: { id: candidateId },
    select: { parentId: true },
  });
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true;
    current = await prisma.page.findUnique({
      where: { id: current.parentId },
      select: { parentId: true },
    });
  }
  return false;
}

/** The id of `rootId` plus every (non-trashed) descendant, via breadth-first walk over `parentId`. */
async function subtreeIds(rootId: string): Promise<string[]> {
  const ids = [rootId];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await prisma.page.findMany({
      where: { parentId: { in: frontier }, deletedAt: null },
      select: { id: true },
    });
    frontier = children.map((c) => c.id);
    ids.push(...frontier);
  }
  return ids;
}

/** The id of `rootId` plus every currently-trashed descendant — the mirror of `subtreeIds` for restore. */
async function trashedSubtreeIds(rootId: string): Promise<string[]> {
  const ids = [rootId];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await prisma.page.findMany({
      where: { parentId: { in: frontier }, deletedAt: { not: null } },
      select: { id: true },
    });
    frontier = children.map((c) => c.id);
    ids.push(...frontier);
  }
  return ids;
}
