// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PageNode } from "../lib/api";

// Mock the data layer so the tree renders from a fixed shape without any network.
const tree: PageNode[] = [
  {
    id: "p1",
    parentId: null,
    title: "Finance",
    icon: null,
    agentProfileId: null,
    order: 0,
    deletedAt: null,
    children: [
      { id: "p1a", parentId: "p1", title: "Budget", icon: null, agentProfileId: null, order: 0, deletedAt: null, children: [] },
    ],
  },
];

vi.mock("../lib/queries", () => ({
  useTree: () => ({ data: tree, isLoading: false, isFetching: false }),
  useInvalidateTree: () => () => Promise.resolve(),
}));

import { PageTree } from "./PageTree";

beforeEach(() => vi.clearAllMocks());

function renderTree(onSelect: (id: string) => void) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PageTree selectedId={null} onSelect={onSelect} />
    </QueryClientProvider>
  );
}

describe("PageTree", () => {
  it("renders top-level pages and expands to reveal children on click", async () => {
    const onSelect = vi.fn();
    renderTree(onSelect);

    expect(screen.getByText("Finance")).toBeInTheDocument();
    // child hidden until expanded
    expect(screen.queryByText("Budget")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /expand/i }));
    expect(screen.getByText("Budget")).toBeInTheDocument();
  });

  it("selecting a page fires onSelect with its id", async () => {
    const onSelect = vi.fn();
    renderTree(onSelect);
    await userEvent.click(screen.getByText("Finance"));
    expect(onSelect).toHaveBeenCalledWith("p1");
  });
});
