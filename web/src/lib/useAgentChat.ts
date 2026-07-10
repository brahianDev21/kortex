// SPDX-License-Identifier: AGPL-3.0-or-later
// The Home master-agent chat, wired to the streaming WebSocket (SPEC §7.2). Owns the transcript, assembles
// live text deltas into the in-flight agent bubble, tracks confirmation-gated proposals, and exposes
// send/interrupt/resolve. The server-side `sessionId` is persisted to localStorage on the `session`
// frame (fired at the START of every turn, before any model call), and the visible transcript is
// rehydrated from `GET /chat/sessions/:id/messages` on mount when a stored session exists — so a
// reload shows the prior conversation, and a turn that never reaches its terminal `reply` still leaves
// a usable session id for "Continue".
import { useCallback, useEffect, useReducer, useRef } from "react";
import { AgentStreamClient, type ConfirmDecision, type ServerFrame } from "./agentStream";
import { api } from "./api";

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
  | { kind: "reset"; activeAgent: string }
  /** Push a client-side notice (slash-command output, errors) without involving the server. */
  | { kind: "system"; text: string }
  /** `/compact` landed: drop the transcript, adopt the new session, show the recap. */
  | { kind: "compacted"; sessionId: string; summary: string }
  /** Replace the visible transcript with a sequence of pre-existing messages, e.g. from
   *  `GET /chat/sessions/:id/messages`. Each entry maps to a `Turn`; streaming flags are always
   *  false since these are completed turns. */
  | {
      kind: "hydrate";
      turns: Array<Omit<Turn, "id"> & { id?: number }>;
      sessionId: string;
    };

/**
 * Slash commands are handled entirely on the client and never reach the model (they are UI verbs, not
 * requests to an agent). A command is recognised only when the whole message is a single `/word` token,
 * so ordinary prose that happens to start with a slash ("/clear the second column, please") still goes
 * to the agent as a normal message.
 */
export type SlashCommand =
  | { name: "clear" }
  | { name: "compact" }
  | { name: "help" }
  | { name: "unknown"; raw: string };

export function parseSlashCommand(text: string): SlashCommand | null {
  if (!text.startsWith("/")) return null;
  if (/\s/.test(text)) return null; // multi-token → prose, hand it to the agent
  const word = text.slice(1).toLowerCase();
  if (word === "clear" || word === "compact" || word === "help") return { name: word };
  return { name: "unknown", raw: text };
}

const HELP_TEXT = [
  "/clear — start a new chat (drops this session's context)",
  "/compact — summarize this chat and continue with the recap as context",
  "/help — show this list",
].join("\n");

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

    case "system":
      return pushTurn(state, { role: "system", text: action.text });

    case "compacted": {
      // The recap replaces the transcript: the old turns are no longer what the model sees, so showing
      // them would misrepresent the agent's context. The old session still exists server-side.
      const fresh: ChatState = { ...INITIAL_CHAT, activeAgent: state.activeAgent, nextId: state.nextId };
      const withNotice = pushTurn(fresh, { role: "system", text: "Compacted this chat." });
      const withSummary = pushTurn(withNotice, {
        role: "agent",
        text: action.summary,
        agent: state.activeAgent,
      });
      return { ...withSummary, sessionId: action.sessionId };
    }

    case "hydrate": {
      // Replay a stored session's messages into the visible transcript. Stamp ids sequentially so the
      // existing `nextId` monotonic guarantee holds for any subsequent streaming turn.
      const baseId = state.nextId;
      const turns: Turn[] = action.turns.map((t, i) => ({
        ...t,
        streaming: false,
        id: t.id ?? baseId + i,
      }));
      return {
        ...state,
        turns,
        sessionId: action.sessionId,
        nextId: baseId + action.turns.length,
        streaming: false,
        streamingIdx: -1,
      };
    }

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

        case "session": {
          // Stamp the session id immediately — the terminal `reply` may never arrive (error, drop), and
          // a "continue with the task" follow-up still needs to reach this same session row. The actual
          // `writeStoredSession` call lives in the hook so it can capture the *current* pageId.
          return { ...state, sessionId: f.sessionId };
        }

        case "model_fallback": {
          // The gateway swapped models mid-turn — anything streamed so far is stale (it was being
          // produced by the primary that just errored). Clear the in-flight bubble so the user does
          // not watch half-formed text get scribbled over by a fresh reply, and surface a system
          // note naming the new model. The agent label stays the same; the model underneath changed.
          const cleared =
            state.streamingIdx >= 0
              ? patchTurn(state.turns, state.streamingIdx, (t) => ({ ...t, text: "", tool: undefined }))
              : state.turns;
          const note = `switched to ${f.to} (primary unavailable)`;
          return {
            ...state,
            turns: [...cleared, { id: state.nextId, role: "system", text: note }],
            nextId: state.nextId + 1,
          };
        }
          // `done` fires per model iteration across a tool loop — not the end of the turn. Ignore.
          return state;

        case "tool_result": {
          // A failed tool call would otherwise disappear into the model's next message — surface it
          // as a system bubble so the user can see WHY the agent's next reply says what it says.
          if (f.ok) return state;
          return pushTurn(state, { role: "system", text: `${f.name} failed: ${f.preview}` });
        }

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
          let ended = endStream(state);
          // Surface any warnings (loop exhaustion, capability skip, etc.) as system bubbles so the
          // user sees *why* the reply looks the way it does, instead of a silent blank turn.
          if (f.warnings && f.warnings.length > 0) {
            for (const w of f.warnings) {
              ended = pushTurn(ended, { role: "system", text: w });
            }
          }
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
      // Persist the session id from the START-of-turn `session` frame (not just the terminal `reply`)
      // so an errored or interrupted turn still leaves a working session id for "Continue".
      if (frame.type === "session") {
        writeStoredSession(optionsRef.current?.pageId, frame.sessionId);
      }
      if (frame.type === "reply") {
        writeStoredSession(optionsRef.current?.pageId, frame.sessionId);
        if (optionsRef.current?.pageId) optionsRef.current.onTurnComplete?.();
      }
      if (frame.type === "page_created") {
        optionsRef.current?.onPageCreated?.();
      }
    });
  }

  // On mount (and whenever the pageId scope changes), pull the stored session's transcript back from
  // the server so a reload shows the prior conversation instead of a blank pane. Failure is
  // intentionally silent — a missing/expired session id simply leaves the pane empty; the user can
  // still send and will start a fresh session on the next turn.
  useEffect(() => {
    const stored = readStoredSession(options?.pageId);
    if (!stored) return;
    let cancelled = false;
    api
      .sessionMessages(stored)
      .then((messages) => {
        if (cancelled) return;
        if (!messages || messages.length === 0) return;
        const turns: Array<Omit<Turn, "id"> & { id?: number }> = messages.map((m) => ({
          role: m.role === "user" ? "you" : m.role === "assistant" ? "agent" : "system",
          text: m.content,
          // agent labels are not persisted on the message row; we don't try to recover them here —
          // a missing label renders as the default "master agent" badge downstream.
        }));
        dispatch({ kind: "hydrate", turns, sessionId: stored });
      })
      .catch(() => {
        // Session no longer exists (server cleared) or transient failure — drop the stale id so a
        // subsequent send starts a fresh one instead of being wedged on a ghost session.
        if (cancelled) return;
        writeStoredSession(options?.pageId, null);
      });
    return () => {
      cancelled = true;
    };
    // options?.pageId is the only scope key that affects which session we read from; re-running on
    // every other `options` reference change would be wasted work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options?.pageId]);

  useEffect(() => {
    const client = clientRef.current;
    return () => client?.close();
  }, []);

  const clearSession = useCallback(() => {
    writeStoredSession(optionsRef.current?.pageId, null);
    dispatch({ kind: "reset", activeAgent: optionsRef.current?.initialAgent ?? INITIAL_CHAT.activeAgent });
  }, []);

  /** Run a slash command locally. Never touches the WebSocket — these are UI verbs, not agent requests. */
  const runCommand = useCallback(
    async (command: SlashCommand): Promise<void> => {
      switch (command.name) {
        case "help":
          dispatch({ kind: "system", text: HELP_TEXT });
          return;

        case "clear":
          clearSession();
          dispatch({ kind: "system", text: "Started a new chat." });
          return;

        case "compact": {
          const sessionId = sessionRef.current;
          if (!sessionId) {
            dispatch({ kind: "system", text: "Nothing to compact yet — this chat is empty." });
            return;
          }
          dispatch({ kind: "system", text: "Compacting…" });
          try {
            const result = await api.compactSession(sessionId);
            writeStoredSession(optionsRef.current?.pageId, result.sessionId);
            dispatch({ kind: "compacted", sessionId: result.sessionId, summary: result.summary });
          } catch (err) {
            // Leave the transcript and the old session id untouched — a failed compact must not lose
            // the conversation it was trying to preserve.
            dispatch({ kind: "system", text: `Couldn't compact: ${(err as Error).message}` });
          }
          return;
        }

        case "unknown":
          dispatch({ kind: "system", text: `Unknown command "${command.raw}". Try /help.` });
          return;
      }
    },
    [clearSession]
  );

  const send = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text) return;

      const command = parseSlashCommand(text);
      if (command) {
        void runCommand(command);
        return;
      }

      dispatch({ kind: "user_send", text });
      clientRef.current?.send({
        type: "user_message",
        text,
        sessionId: sessionRef.current,
        pageId: optionsRef.current?.pageId ?? null,
      });
    },
    [runCommand]
  );

  const interrupt = useCallback(() => {
    clientRef.current?.interrupt();
  }, []);

  const resolve = useCallback((id: string, decision: ConfirmDecision) => {
    dispatch({ kind: "confirm_local", id, decision });
    clientRef.current?.confirm(id, decision);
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
