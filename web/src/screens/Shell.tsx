// SPDX-License-Identifier: AGPL-3.0-or-later
// The workspace frame (SPEC §8.2). The page tree and block editor arrive in later slices; what's here now
// is the frame and the signature surface — the master-agent chat you talk to. Sending a message hits the
// real /chat endpoint, so a freshly-onboarded workspace can be talked to immediately.
import { useRef, useState } from "react";
import { api, ApiError, type OnboardingStatus } from "../lib/api";
import { useAuth } from "../state/auth";
import { Brand, Button, Tag } from "../ui";

interface Turn {
  id: number;
  role: "you" | "agent" | "system";
  text: string;
  agent?: string;
}

export function Shell({ status }: { status: OnboardingStatus }): JSX.Element {
  const clearToken = useAuth((s) => s.clearToken);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [activeAgent, setActiveAgent] = useState("master agent");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const nextId = useRef(1);
  const scroller = useRef<HTMLDivElement>(null);

  function push(turn: Omit<Turn, "id">): void {
    setTurns((prev) => [...prev, { ...turn, id: nextId.current++ }]);
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: 1e9, behavior: "smooth" }));
  }

  async function send(): Promise<void> {
    const text = draft.trim();
    if (!text || sending) return;
    setDraft("");
    setSending(true);
    push({ role: "you", text });
    try {
      const reply = await api.chat(text, sessionId);
      setSessionId(reply.sessionId);
      setActiveAgent(reply.activeAgent);
      push({ role: "agent", text: reply.reply || "(no reply)", agent: reply.activeAgent });
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : "Couldn’t reach the model. Check your key in setup.";
      push({ role: "system", text: message });
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div className="grid min-h-full grid-cols-1 md:grid-cols-[240px_1fr]">
      <aside className="themed hidden flex-col border-r border-border bg-surface md:flex">
        <div className="px-5 py-5">
          <Brand />
        </div>
        <nav className="flex-1 px-5">
          <p className="font-mono text-xs uppercase tracking-widest text-faint">Pages</p>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            No pages yet. Ask the master agent below to start one.
          </p>
        </nav>
        <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-4">
          <Tag>{status.defaultModel ?? "no model"}</Tag>
          <button
            type="button"
            onClick={clearToken}
            className="text-xs text-faint hover:text-muted"
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="grid min-h-full grid-rows-[auto_1fr_auto]">
        <header className="themed flex items-center justify-between border-b border-border px-6 py-4">
          <span className="font-display text-sm font-medium text-muted md:hidden">
            <Brand size={18} />
          </span>
          <span className="hidden text-sm text-muted md:block">Home</span>
          <span className="flex items-center gap-2 text-xs text-faint">
            talking to <Tag>{activeAgent}</Tag>
          </span>
        </header>

        <div ref={scroller} className="overflow-y-auto px-6">
          <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-end gap-4 py-8">
            {turns.length === 0 ? (
              <Welcome model={status.defaultModel} />
            ) : (
              turns.map((t) => <Bubble key={t.id} turn={t} />)
            )}
          </div>
        </div>

        <div className="px-6 pb-6">
          <div className="themed mx-auto flex max-w-2xl items-end gap-3 rounded-xl border border-border bg-surface p-2.5 focus-within:border-ring">
            <textarea
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Ask your workspace to do something…"
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-text placeholder:text-faint focus:outline-none"
            />
            <Button onClick={send} disabled={!draft.trim() || sending} className="shrink-0">
              {sending ? "…" : "Send"}
            </Button>
          </div>
          <p className="mx-auto mt-2 max-w-2xl px-1 font-mono text-[0.7rem] text-faint">
            Enter to send · Shift+Enter for a new line
          </p>
        </div>
      </div>
    </div>
  );
}

function Welcome({ model }: { model: string | null }): JSX.Element {
  return (
    <div className="animate-fade-in text-center">
      <h1 className="font-display text-2xl font-semibold tracking-tight">Talk to your workspace</h1>
      <p className="mx-auto mt-3 max-w-md leading-relaxed text-muted">
        Ask a question, or tell the master agent to build something — a page, a plan, a table. It routes to
        the right agent and does the work.
      </p>
      {model && (
        <p className="mt-4 font-mono text-xs text-faint">
          running <Tag>{model}</Tag>
        </p>
      )}
    </div>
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
        {turn.text}
      </div>
    </div>
  );
}
