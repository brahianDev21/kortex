// SPDX-License-Identifier: AGPL-3.0-or-later
// The Home master-agent chat, wired to the streaming WebSocket (SPEC §7.2). Owns the transcript, assembles
// live text deltas into the in-flight agent bubble, tracks confirmation-gated proposals, and exposes
// send/interrupt/resolve. The visible transcript is per-mount (not rehydrated from history), but the
// server-side `sessionId` is persisted to localStorage so a reload/remount keeps talking to the same
// session — the orchestrator replays that session's prior messages into the model's context, so a
// follow-up like "continue with the task" still means something after a reload.
import { useCallback, useEffect, useReducer, useRef } from "react";
import { AgentStreamClient, type ConfirmDecision, type ServerFrame } from "./agentStream";

/** One session per chat scope (a page, or "master" for Home) so switching pages doesn't cross-talk. */
function sessionStorageKey(pageId?: string | null): string {
  return `kortex.chatSession.${pageId ?? "master"}`;
}

function readStoredSession(pageId?: string | null): string | null {
  try {
    return localStorage.getItem(sessionStorageKey(pageId));
  } catch {
    return null;
  }
}

function writeStoredSession(pageId: string | null | undefined, sessionId: string | null): void {
  try {
    const key = sessionStorageKey(pageId);
    if (sessionId) localStorage.setItem(key, sessionId);
    else localStorage.removeItem(key);
  } catch {
    // localStorage can throw (private browsing, quota) — session continuity is a nicety, not critical.
  }
}

export type Role = "you" | "agent" | "system";

export interface Turn {
  id: number;
  role: Role;
  text: string;
  /** The agent label for an `agent` turn (e.g. "master agent"). */
  agent?: string;
  /** True while this agent turn is still streaming — drives the live caret. */
  streaming?: boolean;
  /** True when the user interrupted this turn before it finished. */
  interrupted?: boolean;
  /** A transient hint shown mid-stream while the model runs a tool. */
  tool?: string;
}

export type ConfirmState = "pending" | "confirmed" | "declined";

export interface Confirmation {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  state: ConfirmState;
}

export interface ChatState {
  turns: Turn[];
  confirmations: Confirmation[];
  activeAgent: string;
  sessionId: string | null;
  streaming: boolean;
  nextId: number;
  /** Index into `turns` of the agent bubble currently being streamed, or -1. */
  streamingIdx: number;
}

export const INITIAL_CHAT: ChatState = {
  turns: [],
  confirmations: [],
  activeAgent: "master agent",
  sessionId: null,
  streaming: false,
  nextId: 1,
  streamingIdx: -1,
};

export type Action =
  | { kind: "user_send"; text: string }
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "confirm_local"; id: string; decision: ConfirmDecision }
  | { kind: "reset"; activeAgent: string };

function pushTurn(state: ChatState, turn: Omit<Turn, "id">): ChatState {
  return { ...state, turns: [...state.turns, { ...turn, id: state.nextId }], nextId: state.nextId + 1 };
}

/** Replace the turn at `idx` with `patch` applied — keeps the reducer pure. */
function patchTurn(turns: Turn[], idx: number, patch: (t: Turn) => Turn): Turn[] {
  if (idx < 0 || idx >= turns.length) return turns;
  return turns.map((t, i) => (i === idx ? patch(t) : t));
}

/** End an in-flight turn: stop the caret and clear the streaming pointer. */
function endStream(state: ChatState): ChatState {
  return {
    ...state,
    streaming: false,
    streamingIdx: -1,
    turns:
      state.streamingIdx >= 0
        ? patchTurn(state.turns, state.streamingIdx, (t) => ({ ...t, streaming: false }))
        : state.turns,
  };
}

export function chatReducer(state: ChatState, action: Action): ChatState {
  switch (action.kind) {
    case "reset":
      // "New chat": drop the transcript and session id so the next send starts a fresh server session.
      return { ...INITIAL_CHAT, activeAgent: action.activeAgent };

    case "user_send": {
      // Push the user's turn, then open a fresh empty agent bubble to stream into.
      const withUser = pushTurn(state, { role: "you", text: action.text });
      const withAgent = pushTurn(withUser, {
        role: "agent",
        text: "",
        agent: state.activeAgent,
        streaming: true,
      });
      return { ...withAgent, streaming: true, streamingIdx: withAgent.turns.length - 1 };
    }

    case "confirm_local": {
      // Optimistically disable the card; the server's `confirmation_resolved` is the source of truth.
      return {
        ...state,
        confirmations: state.confirmations.map((c) =>
          c.id === action.id
            ? { ...c, state: action.decision === "confirm" ? "confirmed" : "declined" }
            : c
        ),
      };
    }

    case "frame": {
      const f = action.frame;
      switch (f.type) {
        case "connected":
        case "usage":
        case "done":
          // `done` fires per model iteration across a tool loop — not the end of the turn. Ignore.
          return state;

        case "text": {
          if (state.streamingIdx < 0) return state;
          return {
            ...state,
            turns: patchTurn(state.turns, state.streamingIdx, (t) => ({ ...t, text: t.text + f.delta })),
          };
        }

        case "tool_call": {
          if (state.streamingIdx < 0) return state;
          return {
            ...state,
            turns: patchTurn(state.turns, state.streamingIdx, (t) => ({ ...t, tool: f.toolCall.name })),
          };
        }

        case "agent_switch": {
          // Note the hand-off inline and stream the rest under the new label.
          const withMarker = pushTurn(state, { role: "system", text: `routed to ${f.label}` });
          const idx = withMarker.streamingIdx;
          return {
            ...withMarker,
            activeAgent: f.label,
            turns:
              idx >= 0
                ? patchTurn(withMarker.turns, idx, (t) => ({ ...t, agent: f.label }))
                : withMarker.turns,
          };
        }

        case "page_created": {
          // Note the creation inline; the tree refresh itself is handled by the host via onPageCreated.
          return pushTurn(state, { role: "system", text: `created page "${f.title}"` });
        }

        case "confirmation_requested": {
          // A proposal does not end the turn — the model keeps going while the user decides.
          if (state.confirmations.some((c) => c.id === f.id)) return state;
          return {
            ...state,
            confirmations: [...state.confirmations, { id: f.id, tool: f.tool, args: f.args, state: "pending" }],
          };
        }

        case "confirmation_resolved":
          // The optimistic `confirm_local` already settled the card; this is the server's ack of it.
          return state;

        case "interrupted":
          // Ack only — the turn still ends with a terminal `reply` (interrupted: true). Finalize there.
          return state;

        case "reply": {
          const ended = endStream(state);
          const idx = state.streamingIdx;
          const turns =
            idx >= 0
              ? patchTurn(ended.turns, idx, (t) => ({
                  ...t,
                  // Reconcile to the authoritative final text; keep streamed deltas if it came back empty.
                  text: f.reply || t.text || "(no reply)",
                  agent: f.activeAgent,
                  interrupted: f.interrupted,
                  streaming: false,
                  tool: undefined,
                }))
              : ended.turns;
          return { ...ended, turns, sessionId: f.sessionId, activeAgent: f.activeAgent };
        }

        case "error": {
          const ended = endStream(state);
          return pushTurn(ended, { role: "system", text: f.error });
        }

        case "closed": {
          if (!state.streaming) return state;
          const ended = endStream(state);
          return pushTurn(ended, { role: "system", text: "Connection lost — try sending again." });
        }

        default:
          return state;
      }
    }

    default:
      return state;
  }
}

export interface AgentChatOptions {
  /** Bind the chat to a page — included in `user_message` frames and gates `onTurnComplete`. */
  pageId?: string | null;
  /** Fires once per terminal `reply` frame when `pageId` is truthy. Useful for reloading page state. */
  onTurnComplete?: () => void;
  /** Fires whenever the master agent creates a page — the host should refresh its tree query. */
  onPageCreated?: () => void;
  /** Override the initial active agent label (defaults to `INITIAL_CHAT.activeAgent`). */
  initialAgent?: string;
}

export interface AgentChat {
  turns: Turn[];
  confirmations: Confirmation[];
  activeAgent: string;
  streaming: boolean;
  send: (text: string) => void;
  interrupt: () => void;
  resolve: (id: string, decision: ConfirmDecision) => void;
  /** Start a fresh session: clears the transcript and the persisted session id ("New chat"). */
  clearSession: () => void;
}

export function useAgentChat(options?: AgentChatOptions): AgentChat {
  const [state, dispatch] = useReducer(chatReducer, INITIAL_CHAT, (init) => ({
    ...init,
    activeAgent: options?.initialAgent ?? init.activeAgent,
    sessionId: readStoredSession(options?.pageId),
  }));
  const clientRef = useRef<AgentStreamClient | null>(null);
  // Mirror sessionId in a ref so `send` stays a stable callback without re-subscribing the socket.
  const sessionRef = useRef<string | null>(null);
  // Mirror `options` so the stable onFrame callback always reads fresh values without re-subscribing.
  const optionsRef = useRef<AgentChatOptions | undefined>(options);
  optionsRef.current = options;
  sessionRef.current = state.sessionId;

  if (clientRef.current === null) {
    clientRef.current = new AgentStreamClient((frame) => {
      dispatch({ kind: "frame", frame });
      if (frame.type === "reply") {
        writeStoredSession(optionsRef.current?.pageId, frame.sessionId);
        if (optionsRef.current?.pageId) optionsRef.current.onTurnComplete?.();
      }
      if (frame.type === "page_created") {
        optionsRef.current?.onPageCreated?.();
      }
    });
  }

  useEffect(() => {
    const client = clientRef.current;
    return () => client?.close();
  }, []);

  const send = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text) return;
    dispatch({ kind: "user_send", text });
    clientRef.current?.send({
      type: "user_message",
      text,
      sessionId: sessionRef.current,
      pageId: optionsRef.current?.pageId ?? null,
    });
  }, []);

  const interrupt = useCallback(() => {
    clientRef.current?.interrupt();
  }, []);

  const resolve = useCallback((id: string, decision: ConfirmDecision) => {
    dispatch({ kind: "confirm_local", id, decision });
    clientRef.current?.confirm(id, decision);
  }, []);

  const clearSession = useCallback(() => {
    writeStoredSession(optionsRef.current?.pageId, null);
    dispatch({ kind: "reset", activeAgent: optionsRef.current?.initialAgent ?? INITIAL_CHAT.activeAgent });
  }, []);

  return {
    turns: state.turns,
    confirmations: state.confirmations,
    activeAgent: state.activeAgent,
    streaming: state.streaming,
    send,
    interrupt,
    resolve,
    clearSession,
  };
}
