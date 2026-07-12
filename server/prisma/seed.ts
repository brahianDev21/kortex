// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Idempotent seed for the to-do database feature. Run with `npm run seed`. It:
//   1. finds (or creates) a page titled "to do",
//   2. ensures that page's content has a `taskDatabase` block (dbType "general"),
//   3. upserts one starter task (matched by title, so re-runs don't duplicate it).
//
// Safe to run repeatedly against the real dev DB — every step is a find-or-create.
//
// The content is intentionally generic. The developer's personal working notes live
// in `seed.local.ts` (gitignored) and are exposed via `npm run seed:local`.
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

interface Block {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  text?: string;
  children?: Block[];
}

const STARTER_TITLE = "Welcome to Kortex — try your first task";

const STARTER_DESCRIPTION = [
  "This is a sample task created by the seed script.",
  "Delete it or mark it done, then create your own — open the chat and ask the agent.",
].join("\n");

// Tomorrow, as a UTC calendar date (matches how the frontend stores due dates).
function tomorrowUtcMidnight(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
}

async function ensureToDoPage(): Promise<{ id: string; content: Block[] }> {
  const existing = await prisma.page.findFirst({
    where: { deletedAt: null, title: { in: ["to do", "To do", "To Do", "todo", "Todo"] } },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return { id: existing.id, content: JSON.parse(existing.content) as Block[] };

  const created = await prisma.page.create({ data: { title: "to do", content: "[]" } });
  return { id: created.id, content: [] };
}

async function ensureTaskDatabaseBlock(pageId: string, content: Block[]): Promise<void> {
  if (content.some((b) => b.type === "taskDatabase")) return;
  const block: Block = {
    id: `${pageId}__taskdb`,
    type: "taskDatabase",
    text: "Task database (general)",
    props: { dbType: "general" },
  };
  const next = [...content, block];
  await prisma.page.update({ where: { id: pageId }, data: { content: JSON.stringify(next) } });
}

async function ensureStarterTask(pageId: string): Promise<void> {
  const existing = await prisma.task.findFirst({ where: { title: STARTER_TITLE } });
  if (existing) return;
  await prisma.task.create({
    data: {
      title: STARTER_TITLE,
      description: STARTER_DESCRIPTION,
      dueDate: tomorrowUtcMidnight(),
      type: "general",
      completed: false,
      sourcePageId: pageId,
    },
  });
}

async function main(): Promise<void> {
  const page = await ensureToDoPage();
  await ensureTaskDatabaseBlock(page.id, page.content);
  await ensureStarterTask(page.id);
  console.log(`Seed complete. "to do" page id=${page.id}, task database + starter task ensured.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
