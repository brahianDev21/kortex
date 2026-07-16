// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable presentation surface for an agent chat (SPEC §7.2). The panel owns the local draft, the
// scroller, the auto-scroll-on-update behaviour, the transcript bubbles, and the confirmation cards;
// the caller wires the actual chat state via the `chat` prop (an `AgentChat` from `useAgentChat`).
// `emptyState` lets the host swap in its own welcome card (e.g. Home shows the master-agent intro, a
// per-page panel could show page-scoped hints) without leaking host-specific copy into this component.
import { useCallback, useEffect, useRef, useState } from "react";
import { type AgentChat, type Turn, type Confirmation } from "../lib/useAgentChat";
import { useSpeech } from "../lib/useSpeech";
import { Button, Tag, TypingDots } from "../ui";

export function AgentChatPanel({
  chat,
  emptyState,
  placeholder,
}: {
  chat: AgentChat;
  emptyState?: React.ReactNode;
  placeholder?: string;
}): JSX.Element {
  const { turns, confirmations, streaming, send, interrupt, resolve, clearSession } = chat;
  const [draft, setDraft] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  // Voice dictation (SPEC §8.6). Each finalized chunk is appended to the draft; the user still reviews
  // and sends it by hand — nothing reaches the agent unspoken-for.
  const appendTranscript = useCallback((text: string) => {
    setDraft((d) => (d ? `${d} ${text}` : text));
  }, []);
  const speech = useSpeech({ onFinal: appendTranscript });

  // Follow the tail as tokens stream in and as new turns / confirmations arrive.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 1e9, behavior: "smooth" });
  }, [turns, confirmations]);

  function submit(): void {
    const text = draft.trim();
    if (!text || streaming) return;
    setDraft("");
    send(text);
  }

  function onKeyDown(e: React.KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  const pending = confirmations.filter((c) => c.state === "pending");

  return (
    <div className="grid h-full grid-rows-[1fr_auto]">
      <div ref={scroller} className="overflow-y-auto px-6">
        <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-end gap-4 py-8">
          {turns.length === 0 ? (
            <>{emptyState ?? null}</>
          ) : (
            turns.map((t) => <Bubble key={t.id} turn={t} />)
          )}
          {confirmations.map((c) => (
            <ConfirmCard key={c.id} confirmation={c} onResolve={resolve} />
          ))}
        </div>
      </div>

      <div className="px-6 pb-6">
        <div className="themed mx-auto flex max-w-2xl items-end gap-3 rounded-xl border border-border bg-surface p-2.5 focus-within:border-ring">
          <textarea
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder ?? "Ask your workspace to do something…"}
            className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-text placeholder:text-faint focus:outline-none"
          />
          {speech.supported && (
            <button
              type="button"
              onClick={() => (speech.listening ? speech.stop() : speech.start())}
              aria-label={speech.listening ? "Stop voice input" : "Start voice input"}
              aria-pressed={speech.listening}
              className={`shrink-0 rounded p-2 transition-colors ${
                speech.listening ? "text-accent animate-pulse" : "text-faint hover:text-text"
              }`}
            >
              <MicIcon />
            </button>
          )}
          {streaming ? (
            <Button variant="ghost" onClick={interrupt} className="shrink-0">
              Stop
            </Button>
          ) : (
            <Button onClick={submit} disabled={!draft.trim()} className="shrink-0">
              Send
            </Button>
          )}
        </div>
        <div className="mx-auto mt-2 flex max-w-2xl items-center justify-between px-1">
          <p className="font-mono text-[0.7rem] text-faint">
            {speech.listening
              ? `listening…${speech.interim ? ` ${speech.interim}` : ""}`
              : pending.length > 0
                ? `${pending.length} action${pending.length > 1 ? "s" : ""} awaiting your confirmation`
                : "Enter to send · Shift+Enter for a new line"}
          </p>
          {turns.length > 0 && (
            <button
              type="button"
              onClick={clearSession}
              disabled={streaming}
              className="font-mono text-[0.7rem] text-faint hover:text-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              New chat
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ConfirmCard({
  confirmation,
  onResolve,
}: {
  confirmation: Confirmation;
  onResolve: (id: string, decision: "confirm" | "decline") => void;
}): JSX.Element {
  const { id, tool, args, state } = confirmation;
  const resolved = state !== "pending";
  return (
    <div className="themed mx-auto w-full max-w-md rounded-xl border border-border bg-surface-2 p-4">
      <div className="flex items-center gap-2 text-sm text-text">
        <span>Confirm</span> <Tag>{tool}</Tag>
      </div>
      <pre className="mt-2 max-h-40 overflow-auto rounded border border-border bg-surface px-3 py-2 font-mono text-[0.7rem] text-muted">
        {JSON.stringify(args, null, 2)}
      </pre>
      {resolved ? (
        <p className="mt-3 text-xs text-faint">
          {state === "confirmed" ? "Confirmed — running." : "Declined."}
        </p>
      ) : (
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onResolve(id, "decline")}>
            Decline
          </Button>
          <Button onClick={() => onResolve(id, "confirm")}>Confirm</Button>
        </div>
      )}
    </div>
  );
}

function MicIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M5 11a7 7 0 0 0 14 0M12 18v3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Bubble({ turn }: { turn: Turn }): JSX.Element {
  if (turn.role === "system") {
    return (
      <div className="mx-auto rounded-md border border-border bg-surface-2 px-3 py-2 text-center text-xs text-muted">
        {turn.text}
      </div>
    );
  }
  const you = turn.role === "you";
  // An agent bubble that is still empty while streaming shows a spinner instead of a blank line; a tool
  // hint replaces it while the model runs a tool this turn.
  const emptyStreaming = turn.streaming && !turn.text;
  return (
    <div className={you ? "flex justify-end" : "flex flex-col gap-1"}>
      {!you && turn.agent && <span className="font-mono text-[0.7rem] text-faint">{turn.agent}</span>}
      <div
        className={
          you
            ? "themed max-w-[85%] rounded-xl rounded-br-sm border border-border bg-surface-2 px-3.5 py-2 text-sm text-text"
            : "max-w-[85%] whitespace-pre-wrap text-sm leading-relaxed text-text"
        }
      >
        {emptyStreaming ? (
          <TypingDots label={turn.tool ? `using ${turn.tool}…` : "thinking…"} />
        ) : (
          <>
            {turn.text}
            {turn.streaming && <span className="ml-0.5 inline-block animate-pulse text-accent">▋</span>}
          </>
        )}
      </div>
      {turn.tool && !emptyStreaming && turn.streaming && (
        <span className="font-mono text-[0.7rem] text-faint">using {turn.tool}…</span>
      )}
      {turn.interrupted && <span className="font-mono text-[0.7rem] text-faint">interrupted</span>}
    </div>
  );
}
