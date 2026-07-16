// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Task } from "../lib/api";

// Mock the task hooks so the block renders from fixed data with spyable mutations — no network.
const createMutate = vi.fn((_vars: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
const updateMutate = vi.fn((_vars: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
const deleteMutate = vi.fn((_vars: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());

// "today" as the component computes it (UTC start-of-day), so a task due today lands in the visible grid.
const now = new Date();
const todayISO = new Date(
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
).toISOString();

const sampleTask: Task = {
  id: "task_1",
  title: "IA research",
  description: "gate detection",
  dueDate: todayISO,
  type: "general",
  completed: false,
  sourcePageId: "p1",
  order: 0,
  createdAt: todayISO,
  updatedAt: todayISO,
};

vi.mock("../lib/queries", () => ({
  // `inRange` passes `from`; `before` (overdue) passes only `to`. Return the task only for the range
  // query so it renders once (not also in an overdue list).
  useTasks: (params: { from?: string }) => ({
    data: params.from ? [sampleTask] : [],
    isLoading: false,
  }),
  useCreateTask: () => ({ mutate: createMutate, isPending: false }),
  useUpdateTask: () => ({ mutate: updateMutate, isPending: false }),
  useDeleteTask: () => ({ mutate: deleteMutate, isPending: false }),
}));

import { TaskDatabaseView } from "./TaskDatabaseBlock";

beforeEach(() => {
  vi.clearAllMocks();
});

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ctxRef = { current: { pageId: "p1" } };
  return render(
    <QueryClientProvider client={client}>
      <TaskDatabaseView dbType="general" ctxRef={ctxRef} />
    </QueryClientProvider>
  );
}

describe("TaskDatabaseView", () => {
  it("renders a task due today in the monthly calendar", () => {
    renderView();
    expect(screen.getByRole("button", { name: "IA research" })).toBeInTheDocument();
  });

  it("switches between daily / weekly / monthly views", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole("button", { name: "daily" }));
    // Daily view shows the day's list including today's task.
    expect(screen.getByRole("button", { name: "IA research" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "weekly" }));
    // Weekly grid renders weekday headers.
    expect(screen.getAllByText("Mon").length).toBeGreaterThan(0);
  });

  it("opens the modal on + Add task and creates with the db type + source page", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole("button", { name: "+ Add task" }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByPlaceholderText("What needs doing?"), "Buy milk");
    await user.click(within(dialog).getByRole("button", { name: "Add task" }));

    expect(createMutate).toHaveBeenCalledTimes(1);
    const [input] = createMutate.mock.calls[0]!;
    expect(input).toMatchObject({ title: "Buy milk", type: "general", sourcePageId: "p1" });
  });

  it("toggles a task done via its checkbox", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole("checkbox", { name: "Mark done" }));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    const [vars] = updateMutate.mock.calls[0]!;
    expect(vars).toMatchObject({ id: "task_1", patch: { completed: true } });
  });
});
