// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UsageSummary } from "../lib/api";

// Mock the queries module so the dashboard renders from a fixed shape without any network, and the
// model-control mutation is a vi.fn() we can assert against.
const usage: UsageSummary = {
  totals: { tokensIn: 1230, tokensOut: 740, costUsd: 0.42, turns: 6 },
  byDay: [
    { date: "2026-07-01", tokensIn: 100, tokensOut: 50, costUsd: 0.02 },
    { date: "2026-07-02", tokensIn: 230, tokensOut: 140, costUsd: 0.08 },
    { date: "2026-07-03", tokensIn: 400, tokensOut: 250, costUsd: 0.15 },
    { date: "2026-07-04", tokensIn: 500, tokensOut: 300, costUsd: 0.17 },
  ],
  byModel: [
    { model: "anthropic/claude-sonnet-5", tokensIn: 900, tokensOut: 540, costUsd: 0.3, turns: 4 },
    { model: "openai/gpt-4o", tokensIn: 330, tokensOut: 200, costUsd: 0.12, turns: 2 },
  ],
};

const setDefaultModel = vi.fn();
vi.mock("../lib/queries", () => ({
  useUsage: vi.fn(),
  useSetDefaultModel: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    status: vi.fn(),
  },
}));

import { useUsage, useSetDefaultModel } from "../lib/queries";
import { api } from "../lib/api";
import { Dashboard } from "./Dashboard";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.status).mockResolvedValue({
    onboarded: true,
    paletteId: null,
    defaultModel: "anthropic/claude-sonnet-5",
    hasModelKey: true,
  });
  vi.mocked(useUsage).mockReturnValue({
    data: usage,
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useUsage>);
  vi.mocked(useSetDefaultModel).mockReturnValue({
    mutate: setDefaultModel,
    isPending: false,
    isError: false,
    error: null,
  } as unknown as ReturnType<typeof useSetDefaultModel>);
});

function renderDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>
  );
}

describe("Dashboard", () => {
  it("renders totals, a chart, and the per-model breakdown from the usage data", async () => {
    renderDashboard();

    // Totals — formatted with currency / locale-specific grouping.
    expect(screen.getByText("$0.42")).toBeInTheDocument();
    expect(screen.getByText(/1[.,\s]230/)).toBeInTheDocument();
    expect(screen.getByText("740")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();

    // Per-model rows render in cost-descending order. (The model id also appears in the
    // model-control help text, so the list rows are matched by their "N turns" suffix.)
    expect(screen.getByText(/4 turns/)).toBeInTheDocument();
    expect(screen.getByText(/2 turns/)).toBeInTheDocument();
    expect(screen.getAllByText("anthropic/claude-sonnet-5").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("openai/gpt-4o").length).toBeGreaterThanOrEqual(1);

    // Spend chart has an svg with bars.
    const chart = screen.getByRole("img", { name: /daily spend/i });
    expect(chart.querySelectorAll("rect")).toHaveLength(usage.byDay.length);
  });

  it("shows the current model and writes back through the mutation on Save", async () => {
    renderDashboard();
    // The current default model is seeded into the input.
    const input = await screen.findByDisplayValue("anthropic/claude-sonnet-5");
    await userEvent.clear(input);
    await userEvent.type(input, "openai/gpt-4o-mini");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setDefaultModel).toHaveBeenCalledWith("openai/gpt-4o-mini"));
  });

  it("renders an empty state when there is no usage yet", () => {
    vi.mocked(useUsage).mockReturnValue({
      data: { totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, turns: 0 }, byDay: [], byModel: [] },
      isLoading: false,
      isError: false,
    } as unknown as ReturnType<typeof useUsage>);

    renderDashboard();

    // Totals are zero, with the friendly zero formatters.
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    // Chart and breakdown have empty states.
    expect(screen.getByText(/Nothing to plot yet/)).toBeInTheDocument();
    expect(screen.getByText(/No model usage yet/)).toBeInTheDocument();
  });
});
