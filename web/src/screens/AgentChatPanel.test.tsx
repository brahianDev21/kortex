// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpeechInput } from "../lib/useSpeech";

// Mock the speech hook so the panel test drives voice state without a real microphone.
const speechState: SpeechInput = {
  supported: true,
  listening: false,
  interim: "",
  start: vi.fn(),
  stop: vi.fn(),
};
vi.mock("../lib/useSpeech", () => ({
  useSpeech: (opts: { onFinal: (t: string) => void }) => {
    onFinalCapture = opts.onFinal;
    return speechState;
  },
}));

let onFinalCapture: ((t: string) => void) | null = null;

// jsdom does not implement Element.scrollTo, which the panel calls on every transcript update.
Element.prototype.scrollTo = vi.fn();

import { AgentChatPanel } from "./AgentChatPanel";
import type { AgentChat } from "../lib/useAgentChat";

function stubChat(overrides?: Partial<AgentChat>): AgentChat {
  return {
    turns: [],
    confirmations: [],
    activeAgent: "master agent",
    streaming: false,
    send: vi.fn(),
    interrupt: vi.fn(),
    resolve: vi.fn(),
    clearSession: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  speechState.supported = true;
  speechState.listening = false;
  speechState.interim = "";
  speechState.start = vi.fn();
  speechState.stop = vi.fn();
  onFinalCapture = null;
});

describe("AgentChatPanel voice input", () => {
  it("shows the mic button when speech is supported", () => {
    render(<AgentChatPanel chat={stubChat()} />);
    expect(screen.getByLabelText("Start voice input")).toBeInTheDocument();
  });

  it("hides the mic button when speech is unsupported", () => {
    speechState.supported = false;
    render(<AgentChatPanel chat={stubChat()} />);
    expect(screen.queryByLabelText("Start voice input")).not.toBeInTheDocument();
  });

  it("starts listening when the mic button is clicked", async () => {
    render(<AgentChatPanel chat={stubChat()} />);
    await userEvent.click(screen.getByLabelText("Start voice input"));
    expect(speechState.start).toHaveBeenCalled();
  });

  it("stops listening when the mic is clicked while active", async () => {
    speechState.listening = true;
    render(<AgentChatPanel chat={stubChat()} />);
    await userEvent.click(screen.getByLabelText("Stop voice input"));
    expect(speechState.stop).toHaveBeenCalled();
  });

  it("appends a finalized transcript into the composer draft", async () => {
    render(<AgentChatPanel chat={stubChat()} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");

    // Simulate the hook delivering a final chunk.
    act(() => onFinalCapture?.("buy milk"));
    expect(await screen.findByDisplayValue("buy milk")).toBeInTheDocument();

    // A second chunk is space-joined onto the first.
    act(() => onFinalCapture?.("and eggs"));
    expect(await screen.findByDisplayValue("buy milk and eggs")).toBeInTheDocument();
  });
});
