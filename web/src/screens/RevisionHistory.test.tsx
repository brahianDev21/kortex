// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PageRevision } from "../lib/api";

// Mock the data layer so the panel renders from a fixed shape without any network.
vi.mock("../lib/api", () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      message: string
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    ApiError,
    api: {
      listRevisions: vi.fn(),
      pageVersion: vi.fn(),
      saveContent: vi.fn(),
      undoPage: vi.fn(),
    },
  };
});

import { api, ApiError } from "../lib/api";
import { RevisionHistory } from "./RevisionHistory";

const revisions: PageRevision[] = [
  {
    id: "r2",
    pageId: "p1",
    author: "agent",
    agentProfileId: "researcher",
    summary: "Added a summary section",
    createdAt: "2026-07-01T10:00:00Z",
  },
  {
    id: "r1",
    pageId: "p1",
    author: "user",
    agentProfileId: null,
    summary: "Initial draft",
    createdAt: "2026-06-30T09:00:00Z",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listRevisions).mockResolvedValue(revisions);
  vi.mocked(api.pageVersion).mockResolvedValue([{ id: "b1", type: "paragraph", text: "old text" }]);
  vi.mocked(api.saveContent).mockResolvedValue({ revisionId: "rNew" });
  vi.mocked(api.undoPage).mockResolvedValue([{ id: "b1", type: "paragraph", text: "reverted" }]);
});

function renderPanel(onReload = vi.fn().mockResolvedValue(undefined)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RevisionHistory pageId="p1" onClose={vi.fn()} onReload={onReload} />
    </QueryClientProvider>
  );
  return { onReload };
}

describe("RevisionHistory", () => {
  it("lists revisions newest-first with author and summary", async () => {
    renderPanel();
    expect(await screen.findByText("Added a summary section")).toBeInTheDocument();
    expect(screen.getByText("Initial draft")).toBeInTheDocument();
    // Agent author shows the profile id; user author shows "You".
    expect(screen.getByText("researcher")).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
  });

  it("undoes the last edit and reloads the editor", async () => {
    const { onReload } = renderPanel();
    await screen.findByText("Added a summary section");

    await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

    await waitFor(() => expect(api.undoPage).toHaveBeenCalledWith("p1"));
    expect(onReload).toHaveBeenCalled();
  });

  it("restores an earlier version by reconstructing and saving it", async () => {
    const { onReload } = renderPanel();
    await screen.findByText("Added a summary section");

    // Open the preview for the newest revision (index 0 → the state before it is version 1).
    const [firstPreview] = screen.getAllByRole("button", { name: "Preview" });
    await userEvent.click(firstPreview!);
    await userEvent.click(await screen.findByRole("button", { name: "Restore this version" }));

    await waitFor(() => expect(api.pageVersion).toHaveBeenCalledWith("p1", 1));
    expect(api.saveContent).toHaveBeenCalledWith("p1", [{ id: "b1", type: "paragraph", text: "old text" }]);
    await waitFor(() => expect(onReload).toHaveBeenCalled());
  });

  it("shows a message when there is nothing to undo (409)", async () => {
    vi.mocked(api.undoPage).mockRejectedValue(new ApiError(409, "nothing to undo"));
    renderPanel();
    await screen.findByText("Added a summary section");

    await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

    expect(await screen.findByText("nothing to undo")).toBeInTheDocument();
  });
});
