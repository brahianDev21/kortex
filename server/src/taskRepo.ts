// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task persistence — the global to-do store. Tasks are a first-class cross-page resource (not blocks
// trapped in one Page.content blob), so the calendar views can query by due-date range and the "filter by
// type across pages" goal works with a plain SQL `where`. `type` encodes provenance (the id of the task
// database a task was created from, default "general"); `sourcePageId` is a soft reference (no FK),
// matching the `agentProfileId` / `ChatSession.pageId` convention.
import type { Task } from "@prisma/client";
import { prisma } from "./db.js";

/** Fields the caller can write through create. */
export interface TaskInput {
  title: string;
  description?: string | null;
  dueDate?: Date | null;
  type?: string;
  completed?: boolean;
  sourcePageId?: string | null;
  order?: number;
}

/** Fields the caller can write through update (all optional). */
export interface TaskPatch {
  title?: string;
  description?: string | null;
  dueDate?: Date | null;
  type?: string;
  completed?: boolean;
  sourcePageId?: string | null;
  order?: number;
}

/** Filter for `listTasks`. Omit `from`/`to` to list a whole `type` (the cross-page filter); pass both to
 *  scope to a calendar range (daily/weekly/monthly). `includeUndated` also returns tasks with no `dueDate`
 *  (used so overdue/undated tasks aren't lost when a range is applied). */
export interface TaskListFilter {
  type?: string;
  from?: Date;
  to?: Date;
  includeUndated?: boolean;
}

export async function createTask(input: TaskInput): Promise<Task> {
  return prisma.task.create({
    data: {
      title: input.title,
      description: input.description ?? null,
      dueDate: input.dueDate ?? null,
      type: input.type ?? "general",
      completed: input.completed ?? false,
      sourcePageId: input.sourcePageId ?? null,
      order: input.order ?? 0,
    },
  });
}

export async function getTask(id: string): Promise<Task | null> {
  return prisma.task.findUnique({ where: { id } });
}

/**
 * List tasks, optionally filtered by `type` and a due-date range. When a range is given, tasks with no
 * `dueDate` are excluded unless `includeUndated` is set. Ordered by due date, then explicit `order`, then
 * creation — a stable ordering for the calendar cells and the overdue/undated lists.
 */
export async function listTasks(filter: TaskListFilter = {}): Promise<Task[]> {
  const where: NonNullable<Parameters<typeof prisma.task.findMany>[0]>["where"] = {};
  if (filter.type !== undefined) where.type = filter.type;

  if (filter.from !== undefined || filter.to !== undefined) {
    const range: { gte?: Date; lte?: Date } = {};
    if (filter.from !== undefined) range.gte = filter.from;
    if (filter.to !== undefined) range.lte = filter.to;
    // `includeUndated` also returns tasks with no due date (so overdue/undated tasks aren't dropped when a
    // calendar range is applied); otherwise restrict strictly to the range.
    if (filter.includeUndated) where.OR = [{ dueDate: range }, { dueDate: null }];
    else where.dueDate = range;
  }

  return prisma.task.findMany({
    where,
    orderBy: [{ dueDate: "asc" }, { order: "asc" }, { createdAt: "asc" }],
  });
}

export async function updateTask(id: string, patch: TaskPatch): Promise<Task | null> {
  const data: Record<string, unknown> = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.dueDate !== undefined) data.dueDate = patch.dueDate;
  if (patch.type !== undefined) data.type = patch.type;
  if (patch.completed !== undefined) data.completed = patch.completed;
  if (patch.sourcePageId !== undefined) data.sourcePageId = patch.sourcePageId;
  if (patch.order !== undefined) data.order = patch.order;
  try {
    return await prisma.task.update({ where: { id }, data });
  } catch (err) {
    // P2025 = record not found → treat as no-op so callers branch on null without try/catch.
    if ((err as { code?: string }).code === "P2025") return null;
    throw err;
  }
}

export async function deleteTask(id: string): Promise<number> {
  try {
    await prisma.task.delete({ where: { id } });
    return 1;
  } catch (err) {
    if ((err as { code?: string }).code === "P2025") return 0;
    throw err;
  }
}
