// SPDX-License-Identifier: AGPL-3.0-or-later
// Model-free coverage of the chat reducer's streaming assembly — the deterministic core of the WS wiring.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  chatReducer,
  INITIAL_CHAT,
  useAgentChat,
  parseSlashCommand,
  type ChatState,
  type Action,
} from "./useAgentChat";
import { api } from "./api";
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

  it("renders a failed tool_result as a system bubble so the failure is visible", () => {
    const s = run([
      { kind: "user_send", text: "build a table" },
      frame({ type: "tool_result", id: "c1", name: "create_table", ok: false, preview: "missing rows argument" }),
    ]);
    expect(s.streaming).toBe(true);
    expect(s.turns.at(-1)).toMatchObject({
      role: "system",
      text: "create_table failed: missing rows argument",
    });
  });

  it("ignores successful tool_result frames (ok:true) and surfaces model_fallback as a system note", () => {
    const s = run([
      { kind: "user_send", text: "go" },
      frame({ type: "tool_result", id: "c1", name: "create_table", ok: true, preview: "ok" }),
      frame({ type: "model_fallback", from: "m-a", to: "m-b", reason: "rate limit" }),
    ]);
    // tool_result(ok:true) is silent; model_fallback surfaces a system note naming the new model so
    // the user knows the answer will come from a different one.
    const sysTurns = s.turns.filter((t) => t.role === "system");
    expect(sysTurns).toHaveLength(1);
    expect(sysTurns[0]!.text).toContain("m-b");
  });

  it("clears the in-flight bubble on model_fallback (streamed text becomes stale)", () => {
    // Anything streamed before the swap may have been by the primary that just errored — wiping the
    // half-formed text prevents the user from watching two replies braid together in one bubble.
    const s = run([
      { kind: "user_send", text: "go" },
      frame({ type: "text", delta: "Half " }),
      frame({ type: "text", delta: "streamed" }),
      frame({ type: "model_fallback", from: "m-a", to: "m-b", reason: "rate limit" }),
    ]);
    expect(s.turns[1]!.text).toBe(""); // the agent bubble is cleared
    expect(s.turns[1]!.streaming).toBe(true); // still streaming — the new model will write into it
  });

  it("renders reply.warnings as system bubbles on the terminal frame", () => {
    const s = run([
      { kind: "user_send", text: "loop me" },
      frame({
        type: "reply",
        sessionId: "s",
        reply: "",
        activeAgent: "master agent",
        routedTo: null,
        pendingConfirmations: [],
        interrupted: false,
        warnings: ["Tool loop exceeded 16 iterations; stopping."],
      }),
    ]);
    expect(s.turns.some((t) => t.role === "system" && t.text.includes("exceeded"))).toBe(true);
  });

  it("stores the session id on the start-of-turn 'session' frame so errored turns still survive", () => {
    // A `session` frame arrives FIRST in the turn — before text, before a (potential) reply. The
    // terminal `reply` may never come (model error, dropped connection); this is the only place
    // session continuity gets a chance to land.
    const s = run([
      { kind: "user_send", text: "hi" },
      frame({ type: "session", sessionId: "sess-early" }),
      // no terminal reply — the model hung up after shipping the session id
    ]);
    expect(s.sessionId).toBe("sess-early");
  });

  it("hydrate restores a stored session's transcript without marking turns as streaming", () => {
    const rehydrated = run([
      {
        kind: "hydrate",
        sessionId: "sess-old",
        turns: [
          { role: "you", text: "earlier question" },
          { role: "agent", text: "earlier answer", agent: "Finance agent" },
        ],
      },
    ]);
    expect(rehydrated.sessionId).toBe("sess-old");
    expect(rehydrated.turns).toHaveLength(2);
    expect(rehydrated.turns.map((t) => t.role)).toEqual(["you", "agent"]);
    expect(rehydrated.turns[0]!.streaming).toBe(false);
    // Hydration must end any in-flight stream so the resumed conversation doesn't show a caret.
    expect(rehydrated.streaming).toBe(false);
    expect(rehydrated.streamingIdx).toBe(-1);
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

  it("persists the session id on the start-of-turn 'session' frame (so a hung/error turn still saves it)", () => {
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      const cb = mockClient.getOnFrame();
      if (!cb) throw new Error("AgentStreamClient was not constructed");
      // Only the early `session` frame — no terminal `reply` (simulated model hang).
      cb({ type: "session", sessionId: "sess-early" });
    });
    expect(localStorage.getItem("kortex.chatSession.p1")).toBe("sess-early");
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

// --- Slash commands (§7) ---------------------------------------------------
// Slash commands are UI verbs handled entirely on the client; none of them may reach the model.

describe("parseSlashCommand", () => {
  it("recognises the three commands", () => {
    expect(parseSlashCommand("/clear")).toEqual({ name: "clear" });
    expect(parseSlashCommand("/compact")).toEqual({ name: "compact" });
    expect(parseSlashCommand("/help")).toEqual({ name: "help" });
  });

  it("is case-insensitive", () => {
    expect(parseSlashCommand("/CLEAR")).toEqual({ name: "clear" });
  });

  it("flags a single unknown token as unknown", () => {
    expect(parseSlashCommand("/nope")).toEqual({ name: "unknown", raw: "/nope" });
  });

  it("treats prose that merely starts with a slash as a normal message", () => {
    // "/clear the second column, please" is a request to the agent, not the /clear command.
    expect(parseSlashCommand("/clear the second column, please")).toBeNull();
    expect(parseSlashCommand("/compact this table")).toBeNull();
  });

  it("returns null for ordinary text", () => {
    expect(parseSlashCommand("hello")).toBeNull();
  });
});

describe("useAgentChat slash commands", () => {
  beforeEach(() => {
    localStorage.clear();
    mockClient.sent.length = 0;
    vi.restoreAllMocks();
  });

  it("/help prints the command list and never reaches the socket", () => {
    const { result } = renderHook(() => useAgentChat());
    act(() => result.current.send("/help"));

    expect(mockClient.sent).toHaveLength(0);
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.turns[0]!.role).toBe("system");
    expect(result.current.turns[0]!.text).toContain("/compact");
  });

  it("/nope reports an unknown command and never reaches the socket", () => {
    const { result } = renderHook(() => useAgentChat());
    act(() => result.current.send("/nope"));

    expect(mockClient.sent).toHaveLength(0);
    expect(result.current.turns[0]!.text).toContain('Unknown command "/nope"');
  });

  it("/clear drops the transcript and the stored session id", () => {
    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      mockClient.getOnFrame()!(replyFrame("sess-9"));
    });
    expect(localStorage.getItem("kortex.chatSession.p1")).toBe("sess-9");

    act(() => result.current.send("/clear"));

    expect(localStorage.getItem("kortex.chatSession.p1")).toBeNull();
    // Only the "Started a new chat." notice survives.
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.turns[0]!.text).toBe("Started a new chat.");
  });

  it("/compact swaps to the returned session and shows the recap", async () => {
    const spy = vi
      .spyOn(api, "compactSession")
      .mockResolvedValue({ sessionId: "sess-new", summary: "recap text", compactedMessages: 4 });

    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      mockClient.getOnFrame()!(replyFrame("sess-old"));
    });

    await act(async () => {
      result.current.send("/compact");
    });

    expect(spy).toHaveBeenCalledWith("sess-old");
    expect(localStorage.getItem("kortex.chatSession.p1")).toBe("sess-new");
    // The old turns are gone — they are no longer what the model sees.
    expect(result.current.turns.map((t) => t.text)).toEqual(["Compacted this chat.", "recap text"]);
    // The recap request itself never went to the agent socket.
    expect(mockClient.sent.filter((f) => f.type === "user_message")).toHaveLength(1);
  });

  it("/compact on a failure keeps the transcript and the old session id", async () => {
    vi.spyOn(api, "compactSession").mockRejectedValue(new Error("boom"));

    const { result } = renderHook(() => useAgentChat({ pageId: "p1" }));
    act(() => {
      result.current.send("hi");
      mockClient.getOnFrame()!(replyFrame("sess-old"));
    });
    const before = result.current.turns.length;

    await act(async () => {
      result.current.send("/compact");
    });

    expect(localStorage.getItem("kortex.chatSession.p1")).toBe("sess-old");
    expect(result.current.turns.length).toBeGreaterThan(before);
    expect(result.current.turns.at(-1)!.text).toContain("Couldn't compact: boom");
  });

  it("/compact with no session yet says so instead of calling the API", async () => {
    const spy = vi.spyOn(api, "compactSession");
    const { result } = renderHook(() => useAgentChat());

    await act(async () => {
      result.current.send("/compact");
    });

    expect(spy).not.toHaveBeenCalled();
    expect(result.current.turns[0]!.text).toContain("Nothing to compact yet");
  });
});
