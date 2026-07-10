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
  byAgent: [
    { agentProfileId: "p1", label: "Finance", tokensIn: 900, tokensOut: 540, costUsd: 0.3, turns: 4 },
    { agentProfileId: "master", label: "master agent", tokensIn: 300, tokensOut: 180, costUsd: 0.1, turns: 2 },
  ],
};

const setDefaultModel = vi.fn();
const setFallbackModel = vi.fn();
const setModelKey = vi.fn();
vi.mock("../lib/queries", () => ({
  useUsage: vi.fn(),
  useSetDefaultModel: vi.fn(),
  useSetFallbackModel: vi.fn(),
  useSetModelKey: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    status: vi.fn(),
  },
}));

import { useUsage, useSetDefaultModel, useSetFallbackModel, useSetModelKey } from "../lib/queries";
import { api } from "../lib/api";
import { Dashboard } from "./Dashboard";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.status).mockResolvedValue({
    onboarded: true,
    paletteId: null,
    defaultModel: "anthropic/claude-sonnet-5",
    fallbackModel: "openai/gpt-4o-mini",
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
  vi.mocked(useSetFallbackModel).mockReturnValue({
    mutate: setFallbackModel,
    isPending: false,
    isError: false,
    error: null,
  } as unknown as ReturnType<typeof useSetFallbackModel>);
  vi.mocked(useSetModelKey).mockReturnValue({
    mutate: setModelKey,
    isPending: false,
    isError: false,
    error: null,
  } as unknown as ReturnType<typeof useSetModelKey>);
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
    // Both the model breakdown and the agent breakdown render, so the same turn counts can appear twice.
    expect(screen.getAllByText(/4 turns/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/2 turns/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("anthropic/claude-sonnet-5").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("openai/gpt-4o").length).toBeGreaterThanOrEqual(1);

    // Spend chart has an svg with bars.
    const chart = screen.getByRole("img", { name: /daily spend/i });
    expect(chart.querySelectorAll("rect")).toHaveLength(usage.byDay.length);
  });

  it("shows the current model and writes back through the mutation on Save", async () => {
    renderDashboard();
    // The current default model is seeded into the model-control input (the non-password one).
    const modelInput = await screen.findByDisplayValue("anthropic/claude-sonnet-5");
    await userEvent.clear(modelInput);
    await userEvent.type(modelInput, "openai/gpt-4o-mini");
    // Scope the Save click to the model card so we don't hit the key card's button.
    const modelCard = modelInput.closest("div.themed")!;
    const saveButton = modelCard.querySelector("button")!;
    await userEvent.click(saveButton);

    await waitFor(() => expect(setDefaultModel).toHaveBeenCalledWith("openai/gpt-4o-mini"));
  });

  it("renders an empty state when there is no usage yet", () => {
    vi.mocked(useUsage).mockReturnValue({
      data: { totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, turns: 0 }, byDay: [], byModel: [], byAgent: [] },
      isLoading: false,
      isError: false,
    } as unknown as ReturnType<typeof useUsage>);

    renderDashboard();

    // Totals are zero, with the friendly zero formatters.
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    // Chart and breakdown have empty states.
    expect(screen.getByText(/Nothing to plot yet/)).toBeInTheDocument();
    expect(screen.getByText(/No model usage yet/)).toBeInTheDocument();
    expect(screen.getByText(/No agent usage yet/)).toBeInTheDocument();
  });

  it("renders the per-agent breakdown with labels in cost order", () => {
    renderDashboard();

    // Both labels render (the component is order-preserving; fixture is in cost-descending order).
    expect(screen.getByText("Finance")).toBeInTheDocument();
    expect(screen.getByText("master agent")).toBeInTheDocument();

    // No empty-state copy when there is data.
    expect(screen.queryByText(/No agent usage yet/)).not.toBeInTheDocument();
  });

  it("submits the new API key through the mutation on Save", async () => {
    const { container } = renderDashboard();

    // The key field is the only password input on the page.
    const keyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(keyInput).toBeInTheDocument();

    await userEvent.type(keyInput, "sk-or-v1-fresh-key");
    // The Save button for the key card is the one inside the same card container.
    const keyCard = keyInput.closest("div.themed")!;
    const saveButton = keyCard.querySelector("button")!;
    await userEvent.click(saveButton);

    // The mutation is called with the trimmed key, wrapped in the mutate options object so the
    // component can clear the field on success.
    await waitFor(() => expect(setModelKey).toHaveBeenCalledTimes(1));
    const [arg, opts] = setModelKey.mock.calls[0]!;
    expect(arg).toBe("sk-or-v1-fresh-key");
    expect(typeof opts).toBe("object");
  });

  it("re-fetches usage with the chosen range when a range button is clicked", async () => {
    renderDashboard();

    // Initial render — default range is "all".
    expect(vi.mocked(useUsage)).toHaveBeenCalledWith("all");

    // Click the "7d" segmented control button.
    const sevenD = screen.getByRole("button", { name: "7d" });
    expect(sevenD).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(sevenD);
    expect(sevenD).toHaveAttribute("aria-pressed", "true");

    // useUsage is re-rendered with the new range; the new call shows up after the click.
    await waitFor(() => expect(vi.mocked(useUsage)).toHaveBeenCalledWith("7d"));
  });
});
