// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConnectGate } from "./ConnectGate";
import { useAuth } from "../state/auth";

function renderGate() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <ConnectGate />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  useAuth.getState().clearToken();
});

describe("ConnectGate", () => {
  it("asks for the access token and keeps Connect disabled until one is typed", async () => {
    renderGate();
    expect(screen.getByRole("heading", { name: /connect to your workspace/i })).toBeInTheDocument();

    const connect = screen.getByRole("button", { name: /connect/i });
    expect(connect).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/access token/i), "kxt_demo");
    expect(connect).toBeEnabled();
  });
});
