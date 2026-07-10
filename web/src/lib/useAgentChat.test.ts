// SPDX-License-Identifier: AGPL-3.0-or-later
// Model-free coverage of the chat reducer's streaming assembly — the deterministic core of the WS wiring.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { chatReducer, INITIAL_CHAT, useAgentChat, type ChatState, type Action } from "./useAgentChat";
import type { ClientFrame, ServerFrame } from "./agentStream";

function run(actions: Action[], start: ChatState = INITIAL_CHAT): ChatState {
  return actions.reduce(chatReducer, start);
}
const frame = (f: ServerFrame): Action => ({ kind: "frame", frame: f });

// Replace AgentStreamClient with a capture-only fake so the hook can be driven without a real WS.
// The class is built inside vi.hoisted so vi.mock (hoisted above the imports) can safely reference it.
const mockClient = vi.hoisted(() => {
  const sent: ClientFrame[] = [];
  let onFrameCb: ((f: ServerFrame) => void) | null = null;
  class FakeAgentStreamClient {
    constructor(cb: (f: ServerFrame) => void) {
      onFrameCb = cb;
    }
    send(frame: ClientFrame) {
      sent.push(frame);
    }
    interrupt() {}
    confirm() {}
    close() {}
    ensureOpen() {}
  }
  return { sent, FakeAgentStreamClient, getOnFrame: () => onFrameCb };
});

vi.mock("./agentStream", () => ({
  AgentStreamClient: mockClient.FakeAgentStreamClient,
}));

const replyFrame = (sessionId = "s"): ServerFrame => ({
  type: "reply",
  sessionId,
  reply: "done",
  activeAgent: "master agent",
  routedTo: null,
  pendingConfirmations: [],
  interrupted: false,
});

describe("chatReducer", () => {
  it("opens a streaming agent bubble on send", () => {
    const s = run([{ kind: "user_send", text: "hi" }]);
    expect(s.turns.map((t) => t.role)).toEqual(["you", "agent"]);
    expect(s.streaming).toBe(true);
    expect(s.turns[1]).toMatchObject({ role: "agent", text: "", streaming: true });
    expect(s.streamingIdx).toBe(1);
  });

  it("assembles text deltas into the in-flight bubble", () => {
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "text", delta: "Hel" }),
      frame({ type: "text", delta: "lo" }),
    ]);
    expect(s.turns[1]!.text).toBe("Hello");
  });

  it("ignores per-iteration done frames — only reply finalizes", () => {
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "text", delta: "partial" }),
      frame({ type: "done", finishReason: "tool_calls" }),
    ]);
    expect(s.streaming).toBe(true);
    expect(s.turns[1]!.streaming).toBe(true);
  });

  it("reconciles to the terminal reply text and ends the stream", () => {
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "text", delta: "strea" }),
      frame({
        type: "reply",
        sessionId: "sess-1",
        reply: "Full final answer.",
        activeAgent: "master agent",
        routedTo: null,
        pendingConfirmations: [],
        interrupted: false,
      }),
    ]);
    expect(s.streaming).toBe(false);
    expect(s.streamingIdx).toBe(-1);
    expect(s.turns[1]).toMatchObject({ text: "Full final answer.", streaming: false });
    expect(s.sessionId).toBe("sess-1");
  });

  it("keeps streamed deltas when the reply text is empty", () => {
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "text", delta: "kept" }),
      frame({
        type: "reply",
        sessionId: "s",
        reply: "",
        activeAgent: "master agent",
        routedTo: null,
        pendingConfirmations: [],
        interrupted: false,
      }),
    ]);
    expect(s.turns[1]!.text).toBe("kept");
  });

  it("marks an interrupted turn and stops streaming on its terminal reply", () => {
    const s = run([
      { kind: "user_send", text: "long" },
      frame({ type: "text", delta: "half" }),
      frame({ type: "interrupted" }), // ack only — turn still streaming here
      frame({
        type: "reply",
        sessionId: "s",
        reply: "half",
        activeAgent: "master agent",
        routedTo: null,
        pendingConfirmations: [],
        interrupted: true,
      }),
    ]);
    expect(s.streaming).toBe(false);
    expect(s.turns[1]!.interrupted).toBe(true);
  });

  it("records agent_switch and relabels the bubble without ending the stream", () => {
    const s = run([
      { kind: "user_send", text: "route me" },
      frame({ type: "agent_switch", label: "Finance agent", pageId: "p1" }),
    ]);
    expect(s.activeAgent).toBe("Finance agent");
    expect(s.streaming).toBe(true);
    expect(s.turns.some((t) => t.role === "system" && t.text.includes("Finance agent"))).toBe(true);
    expect(s.turns.find((t) => t.role === "agent")?.agent).toBe("Finance agent");
  });

  it("tracks a confirmation without ending the turn, then settles it optimistically", () => {
    const proposed = run([
      { kind: "user_send", text: "delete it" },
      frame({ type: "confirmation_requested", id: "c1", tool: "delete_page", args: { id: "p1" } }),
    ]);
    expect(proposed.streaming).toBe(true);
    expect(proposed.confirmations).toEqual([
      { id: "c1", tool: "delete_page", args: { id: "p1" }, state: "pending" },
    ]);

    const settled = run(
      [{ kind: "confirm_local", id: "c1", decision: "confirm" }, frame({ type: "confirmation_resolved", id: "c1", ok: true })],
      proposed
    );
    expect(settled.confirmations[0]!.state).toBe("confirmed");
  });

  it("surfaces an error frame as a system turn and ends the stream", () => {
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "error", error: "model unreachable" }),
    ]);
    expect(s.streaming).toBe(false);
    expect(s.turns.at(-1)).toMatchObject({ role: "system", text: "model unreachable" });
  });

  it("reports a mid-turn socket close but stays quiet when idle", () => {
    const dropped = run([{ kind: "user_send", text: "hi" }, frame({ type: "closed", clean: false })]);
    expect(dropped.streaming).toBe(false);
    expect(dropped.turns.at(-1)?.role).toBe("system");

    const idle = run([frame({ type: "closed", clean: false })]);
    expect(idle.turns).toHaveLength(0);
  });
});

describe("useAgentChat (page-scoped)", () => {
  beforeEach(() => {
    mockClient.sent.length = 0;
    localStorage.clear();
  });

  it("includes pageId in the user_message frame sent to the stream", () => {
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hola");
    });
    expect(mockClient.sent).toHaveLength(1);
    expect(mockClient.sent[0]).toMatchObject({
      type: "user_message",
      text: "hola",
      pageId: "p1",
    });
  });

  it("invokes onTurnComplete on a terminal reply only when pageId is set", () => {
    const spy = vi.fn();

    // With pageId — the spy fires once on the terminal reply.
    {
      const { result } = renderHook(() => useAgentChat({ pageId: "p1", onTurnComplete: spy }));
      act(() => {
        result.current.send("hi");
        const cb = mockClient.getOnFrame();
        if (!cb) throw new Error("AgentStreamClient was not constructed");
        cb(replyFrame());
      });
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Without pageId — the spy does not fire.
    spy.mockClear();
    {
      const { result } = renderHook(() => useAgentChat({ onTurnComplete: spy }));
      act(() => {
        result.current.send("hi");
        const cb = mockClient.getOnFrame();
        if (!cb) throw new Error("AgentStreamClient was not constructed");
        cb(replyFrame());
      });
      expect(spy).not.toHaveBeenCalled();
    }
  });
});

describe("useAgentChat session persistence", () => {
  beforeEach(() => {
    mockClient.sent.length = 0;
    localStorage.clear();
  });

  it("persists the session id to localStorage on a terminal reply, scoped by pageId", () => {
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      const cb = mockClient.getOnFrame();
      if (!cb) throw new Error("AgentStreamClient was not constructed");
      cb(replyFrame("sess-42"));
    });
    expect(localStorage.getItem("kortex.chatSession.p1")).toBe("sess-42");
  });

  it("seeds sessionId from localStorage on mount, scoped per page (master uses its own key)", () => {
    localStorage.setItem("kortex.chatSession.p1", "sess-existing");
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("continue");
    });
    expect(mockClient.sent[0]).toMatchObject({ sessionId: "sess-existing" });

    localStorage.setItem("kortex.chatSession.master", "sess-master");
    const home = renderHook(() => useAgentChat());
    act(() => {
      home.result.current.send("hi");
    });
    expect(mockClient.sent[1]).toMatchObject({ sessionId: "sess-master" });
  });

  it("clearSession resets the transcript and drops the stored session id", () => {
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      const cb = mockClient.getOnFrame();
      if (!cb) throw new Error("AgentStreamClient was not constructed");
      cb(replyFrame("sess-42"));
    });
    expect(result.current.turns.length).toBeGreaterThan(0);

    act(() => {
      result.current.clearSession();
    });
    expect(result.current.turns).toHaveLength(0);
    expect(localStorage.getItem("kortex.chatSession.p1")).toBeNull();

    act(() => {
      result.current.send("fresh start");
    });
    expect(mockClient.sent.at(-1)).toMatchObject({ sessionId: null });
  });
});
