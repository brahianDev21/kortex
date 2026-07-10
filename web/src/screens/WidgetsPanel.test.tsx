// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { applyWidgetFilter } from "../lib/useWidgets";

// Mock the API so the panel renders from a fixed Doc — no network.
vi.mock("../lib/api", async () => {
  return {
    api: {
      pageContent: vi.fn(),
    },
  };
});

import { api } from "../lib/api";
import { WidgetsPanel } from "./WidgetsPanel";

const sampleDoc = [
  {
    id: "t_bills",
    type: "table",
    props: {
      columns: [
        { id: "c_name", name: "Name" },
        { id: "c_amount", name: "Amount" },
      ],
      rows: [
        { id: "r1", cells: { c_name: "Rent", c_amount: "1200" } },
        { id: "r2", cells: { c_name: "Electricity", c_amount: "85" } },
        { id: "r3", cells: { c_name: "Renter's insurance", c_amount: "15" } },
      ],
    },
  },
  {
    id: "h",
    type: "h2",
    text: "Bills",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(api.pageContent).mockResolvedValue(sampleDoc);
});

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WidgetsPanel />
    </QueryClientProvider>
  );
}

describe("applyWidgetFilter", () => {
  const rows = [
    { id: "r1", cells: { c_name: "Rent" } },
    { id: "r2", cells: { c_name: "Electricity" } },
    { id: "r3", cells: { c_name: "Renter's insurance" } },
  ];

  it("returns all rows when filter is undefined", () => {
    expect(applyWidgetFilter(rows, undefined)).toEqual(rows);
  });

  it("filters by equals (case-insensitive)", () => {
    const out = applyWidgetFilter(rows, { columnId: "c_name", op: "equals", value: "RENT" });
    expect(out.map((r) => r.id)).toEqual(["r1"]);
  });

  it("filters by contains (case-insensitive substring)", () => {
    const out = applyWidgetFilter(rows, { columnId: "c_name", op: "contains", value: "ren" });
    expect(out.map((r) => r.id).sort()).toEqual(["r1", "r3"]);
  });
});

describe("WidgetsPanel", () => {
  it("renders the empty state when no widgets are configured", () => {
    renderPanel();
    expect(screen.getByText(/No widgets yet/i)).toBeInTheDocument();
  });

  it("adds a widget via the form and renders its rows from a mocked pageContent", async () => {
    renderPanel();
    const user = userEvent.setup();

    await user.type(screen.getByPlaceholderText("Unpaid bills"), "Bills");
    await user.type(screen.getByPlaceholderText("cl…"), "page-1");
    await user.type(screen.getByPlaceholderText("t_bills"), "t_bills");
    await user.click(screen.getByRole("button", { name: "Add" }));

    // The new widget card heading appears.
    expect(await screen.findByText("Bills")).toBeInTheDocument();

    // The mocked api.pageContent was called with the configured pageId.
    expect(api.pageContent).toHaveBeenCalledWith("page-1");

    // All three sample rows are rendered (no filter applied).
    await waitFor(() => {
      expect(screen.getByText("Rent")).toBeInTheDocument();
    });
    expect(screen.getByText("Electricity")).toBeInTheDocument();
    expect(screen.getByText("Renter's insurance")).toBeInTheDocument();

    // Persisted to localStorage.
    const stored = JSON.parse(localStorage.getItem("kortex.homeWidgets.v1") ?? "[]") as Array<{
      title: string;
      pageId: string;
      tableId: string;
    }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ title: "Bills", pageId: "page-1", tableId: "t_bills" });
  });

  it("filters rows client-side when a filter is set on a widget", async () => {
    // Seed a widget with a `contains` filter directly via localStorage so we don't have to drive the
    // form's filter row controls in the DOM — the form path is covered by the test above.
    localStorage.setItem(
      "kortex.homeWidgets.v1",
      JSON.stringify([
        {
          id: "w_seed",
          title: "Anything with 'ren'",
          pageId: "page-1",
          tableId: "t_bills",
          filter: { columnId: "c_name", op: "contains", value: "ren" },
        },
      ])
    );

    renderPanel();

    expect(await screen.findByText("Anything with 'ren'")).toBeInTheDocument();
    await waitFor(() => {
      // "Rent" and "Renter's insurance" both contain "ren"; "Electricity" does not.
      expect(screen.getByText("Rent")).toBeInTheDocument();
      expect(screen.getByText("Renter's insurance")).toBeInTheDocument();
    });
    expect(screen.queryByText("Electricity")).not.toBeInTheDocument();
  });
});
