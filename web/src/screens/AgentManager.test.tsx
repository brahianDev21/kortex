// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentProfile, AgentTool } from "../lib/api";

// Mock the queries module so the screen renders from fixed shapes and the mutations are vi.fn() we can
// assert against. The api module is mocked separately to keep the tool catalogue in one place.
const agents: AgentProfile[] = [
  {
    id: "ap_master",
    name: "Master",
    systemPrompt: null,
    allowedTools: ["read_block", "apply_edits"],
    model: null,
    role: null,
    rules: null,
    skills: [],
    context: null,
    temperature: null,
    isMaster: true,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  },
  {
    id: "ap_finance",
    name: "Finance",
    systemPrompt: null,
    allowedTools: ["read_block", "update_block"],
    model: "anthropic/claude-sonnet-5",
    role: "Finance tracker",
    rules: "No invented numbers.",
    skills: ["budgeting"],
    context: "Tracks the household budget.",
    temperature: 0.3,
    isMaster: false,
    createdAt: "2026-07-02T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z",
  },
];

const tools: AgentTool[] = [
  { name: "read_block", description: "Reveal a block's full content.", destructive: false },
  { name: "apply_edits", description: "Apply a batch of block ops.", destructive: false },
  { name: "update_block", description: "Replace a single block's content.", destructive: false },
  { name: "delete_page", description: "Propose deleting a page.", destructive: true },
];

const createMutate = vi.fn();
const updateMutate = vi.fn();
const deleteMutate = vi.fn();

vi.mock("../lib/queries", () => ({
  useAgents: vi.fn(),
  useAgentTools: vi.fn(),
  useCreateAgent: vi.fn(),
  useUpdateAgent: vi.fn(),
  useDeleteAgent: vi.fn(),
}));

import {
  useAgents,
  useAgentTools,
  useCreateAgent,
  useUpdateAgent,
  useDeleteAgent,
} from "../lib/queries";
import { AgentManager } from "./AgentManager";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useAgents).mockReturnValue({
    data: agents,
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useAgents>);
  vi.mocked(useAgentTools).mockReturnValue({
    data: tools,
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useAgentTools>);
  vi.mocked(useCreateAgent).mockReturnValue({
    mutateAsync: createMutate,
    mutate: createMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useCreateAgent>);
  vi.mocked(useUpdateAgent).mockReturnValue({
    mutateAsync: updateMutate,
    mutate: updateMutate,
    isPending: false,
    variables: undefined,
  } as unknown as ReturnType<typeof useUpdateAgent>);
  vi.mocked(useDeleteAgent).mockReturnValue({
    mutateAsync: deleteMutate,
    mutate: deleteMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useDeleteAgent>);
});

function renderManager() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AgentManager />
    </QueryClientProvider>
  );
}

describe("AgentManager", () => {
  it("renders the profile list and the tool catalogue for the selected profile", async () => {
    renderManager();

    expect(screen.getByText("Master")).toBeInTheDocument();
    expect(screen.getByText("Finance")).toBeInTheDocument();

    // Nothing selected yet — the placeholder shows.
    expect(screen.getByText(/Pick a profile to edit/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    // Editor fields are pre-filled from the loaded profile.
    const nameInput = screen.getByDisplayValue("Finance") as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(screen.getByDisplayValue("Finance tracker")).toBeInTheDocument();
    expect(screen.getByDisplayValue("No invented numbers.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("budgeting")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Tracks the household budget.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("anthropic/claude-sonnet-5")).toBeInTheDocument();
    expect(screen.getByDisplayValue("0.3")).toBeInTheDocument();

    // The tool catalogue renders every known tool; destructive ones carry the tag.
    expect(screen.getByText("read_block")).toBeInTheDocument();
    expect(screen.getByText("delete_page")).toBeInTheDocument();
    const destructiveTags = screen.getAllByText("destructive");
    expect(destructiveTags.length).toBeGreaterThan(0);
  });

  it("creates a new profile when New is clicked", async () => {
    createMutate.mockResolvedValue({
      id: "ap_new",
      name: "Untitled agent",
      allowedTools: [],
      skills: [],
      role: null,
      rules: null,
      context: null,
      model: null,
      temperature: null,
      isMaster: false,
      systemPrompt: null,
      createdAt: "2026-07-08T00:00:00.000Z",
      updatedAt: "2026-07-08T00:00:00.000Z",
    });

    renderManager();
    await userEvent.click(screen.getByRole("button", { name: "New" }));

    await waitFor(() =>
      expect(createMutate).toHaveBeenCalledWith(expect.objectContaining({ name: "Untitled agent" }))
    );
  });

  it("saves edits through the patch mutation with normalized fields", async () => {
    updateMutate.mockResolvedValue({});
    renderManager();

    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    const nameInput = screen.getByDisplayValue("Finance") as HTMLInputElement;
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Renamed");
    // Bump the role field too — that should round-trip.
    const roleInput = screen.getByDisplayValue("Finance tracker") as HTMLInputElement;
    await userEvent.clear(roleInput);
    await userEvent.type(roleInput, "Family finance");

    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateMutate).toHaveBeenCalled());
    const [arg] = updateMutate.mock.calls[0]!;
    expect(arg.id).toBe("ap_finance");
    expect(arg.patch.name).toBe("Renamed");
    expect(arg.patch.role).toBe("Family finance");
    expect(arg.patch.allowedTools).toEqual(expect.arrayContaining(["read_block", "update_block"]));
  });

  it("disables Delete on the master profile", async () => {
    renderManager();
    await userEvent.click(screen.getByRole("button", { name: /Master/ }));

    const deleteButton = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect(deleteButton).toBeDisabled();
  });

  it("calls delete when Delete is clicked on a non-master profile", async () => {
    deleteMutate.mockResolvedValue(1);
    renderManager();
    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteMutate).toHaveBeenCalledWith("ap_finance"));
  });

  it("shows an error message when the delete mutation fails", async () => {
    deleteMutate.mockRejectedValue(new Error("master agent cannot be deleted"));
    renderManager();
    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("master agent cannot be deleted")).toBeInTheDocument();
  });

  it("toggles a tool checkbox in the draft", async () => {
    renderManager();
    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    // The checkbox for update_block uses `id="tool-update_block"`, linked to its <label htmlFor>.
    const updateBlock = document.getElementById("tool-update_block") as HTMLInputElement;
    expect(updateBlock).toBeTruthy();
    // Finance already has update_block granted; toggle it off then back on.
    expect(updateBlock.checked).toBe(true);
    await userEvent.click(updateBlock);
    expect(updateBlock.checked).toBe(false);
    await userEvent.click(updateBlock);
    expect(updateBlock.checked).toBe(true);
  });

  it("disables the Save button until the form is dirty and the name is non-empty", async () => {
    renderManager();
    await userEvent.click(screen.getByRole("button", { name: /Finance/ }));

    const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(saveButton).toBeDisabled();

    const nameInput = screen.getByDisplayValue("Finance") as HTMLInputElement;
    await userEvent.type(nameInput, "!");
    expect(saveButton).not.toBeDisabled();
  });
});