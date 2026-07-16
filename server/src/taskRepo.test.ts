// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — the global to-do task store.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { createTask, getTask, listTasks, updateTask, deleteTask } from "./taskRepo.js";

beforeEach(async () => {
  await prisma.task.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("taskRepo", () => {
  it("creates a task with defaults (type 'general', not completed) and reads it back", async () => {
    const task = await createTask({ title: "Buy milk" });
    expect(task.id).toBeTruthy();
    expect(task.type).toBe("general");
    expect(task.completed).toBe(false);
    expect(task.dueDate).toBeNull();
    expect(await getTask(task.id)).toMatchObject({ title: "Buy milk", type: "general" });
  });

  it("persists all provided fields", async () => {
    const due = new Date("2026-07-11T00:00:00.000Z");
    const task = await createTask({
      title: "IA research",
      description: "gate detection",
      dueDate: due,
      type: "general",
      sourcePageId: "page_1",
    });
    expect(task).toMatchObject({
      title: "IA research",
      description: "gate detection",
      type: "general",
      sourcePageId: "page_1",
    });
    expect(task.dueDate?.toISOString()).toBe(due.toISOString());
  });

  it("filters by type (the cross-page filter)", async () => {
    await createTask({ title: "general task", type: "general" });
    await createTask({ title: "project X task", type: "projectX" });
    const general = await listTasks({ type: "general" });
    expect(general.map((t) => t.title)).toEqual(["general task"]);
    const x = await listTasks({ type: "projectX" });
    expect(x.map((t) => t.title)).toEqual(["project X task"]);
  });

  it("filters by due-date range (the calendar views)", async () => {
    await createTask({ title: "in range", dueDate: new Date("2026-07-11T09:00:00.000Z") });
    await createTask({ title: "out of range", dueDate: new Date("2026-08-01T09:00:00.000Z") });
    await createTask({ title: "no due date" });
    const week = await listTasks({
      from: new Date("2026-07-06T00:00:00.000Z"),
      to: new Date("2026-07-12T23:59:59.999Z"),
    });
    expect(week.map((t) => t.title)).toEqual(["in range"]);
  });

  it("includes undated tasks in a range when asked", async () => {
    await createTask({ title: "in range", dueDate: new Date("2026-07-11T09:00:00.000Z") });
    await createTask({ title: "no due date" });
    const withUndated = await listTasks({
      from: new Date("2026-07-06T00:00:00.000Z"),
      to: new Date("2026-07-12T23:59:59.999Z"),
      includeUndated: true,
    });
    expect(withUndated.map((t) => t.title).sort()).toEqual(["in range", "no due date"]);
  });

  it("updates fields, including toggling completed and clearing the due date", async () => {
    const task = await createTask({ title: "todo", dueDate: new Date("2026-07-11T00:00:00.000Z") });
    const done = await updateTask(task.id, { completed: true, dueDate: null, title: "done" });
    expect(done).toMatchObject({ completed: true, title: "done" });
    expect(done?.dueDate).toBeNull();
  });

  it("returns null updating a missing task and 0 deleting a missing task", async () => {
    expect(await updateTask("nope", { completed: true })).toBeNull();
    expect(await deleteTask("nope")).toBe(0);
  });

  it("deletes a task", async () => {
    const task = await createTask({ title: "temp" });
    expect(await deleteTask(task.id)).toBe(1);
    expect(await getTask(task.id)).toBeNull();
  });
});
