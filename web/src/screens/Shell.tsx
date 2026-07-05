// SPDX-License-Identifier: AGPL-3.0-or-later
// The workspace frame (SPEC §8.2, §8.3): a page-tree sidebar on the left; the main area shows the master
// chat (Home), a page in the block editor, or the trash. Selecting a page in the tree opens it; "Home"
// returns to the master-agent command surface.
import { useEffect, useRef, useState } from "react";
import { type OnboardingStatus, type PageNode, type PageMeta } from "../lib/api";
import { useAuth } from "../state/auth";
import { useTree, useInvalidateTree } from "../lib/queries";
import { useAgentChat, type Turn, type Confirmation } from "../lib/useAgentChat";
import { Brand, Button, Tag, Spinner } from "../ui";
import { PageTree } from "./PageTree";
import { PageEditor } from "./PageEditor";
import { TrashPanel } from "./TrashPanel";

type View = { kind: "home" } | { kind: "page"; id: string } | { kind: "trash" };

export function Shell({ status }: { status: OnboardingStatus }): JSX.Element {
  const clearToken = useAuth((s) => s.clearToken);
  const invalidateTree = useInvalidateTree();
  const treeQ = useTree();
  const [view, setView] = useState<View>({ kind: "home" });

  const selectedPage =
    view.kind === "page" ? findNode(treeQ.data ?? [], view.id) : null;

  return (
    <div className="grid min-h-full grid-cols-1 md:grid-cols-[248px_1fr]">
      <aside className="themed hidden min-h-0 flex-col border-r border-border bg-surface md:flex">
        <div className="px-5 py-5">
          <Brand />
        </div>
        <nav className="flex flex-col gap-0.5 px-3 pb-2">
          <NavItem label="Home" active={view.kind === "home"} onClick={() => setView({ kind: "home" })} />
          <NavItem label="Trash" active={view.kind === "trash"} onClick={() => setView({ kind: "trash" })} />
        </nav>
        <div className="mt-1 border-t border-border pt-3" />
        <PageTree
          selectedId={view.kind === "page" ? view.id : null}
          onSelect={(id) => setView({ kind: "page", id })}
        />
        <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-4">
          <Tag>{status.defaultModel ?? "no model"}</Tag>
          <button type="button" onClick={clearToken} className="text-xs text-faint hover:text-muted">
            Sign out
          </button>
        </div>
      </aside>

      <main className="min-h-0">
        {view.kind === "home" && <HomeChat model={status.defaultModel} />}
        {view.kind === "trash" && <TrashPanel />}
        {view.kind === "page" &&
          (selectedPage ? (
            <PageEditor page={selectedPage} onRenamed={() => void invalidateTree()} />
          ) : treeQ.isFetching ? (
            <div className="grid h-full place-items-center">
              <Spinner label="Opening…" />
            </div>
          ) : (
            <MissingPage onHome={() => setView({ kind: "home" })} />
          ))}
      </main>
    </div>
  );
}

function NavItem({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "rounded px-2 py-1.5 text-left text-sm " +
        (active ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2/60 hover:text-text")
      }
    >
      {label}
    </button>
  );
}

function MissingPage({ onHome }: { onHome: () => void }): JSX.Element {
  return (
    <div className="grid h-full place-items-center px-6 text-center">
      <div>
        <p className="text-muted">That page isn’t here anymore.</p>
        <div className="mt-4">
          <Button variant="ghost" onClick={onHome}>
            Back to Home
          </Button>
        </div>
      </div>
    </div>
  );
}

function findNode(tree: PageNode[], id: string): PageMeta | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const inChild = findNode(node.children, id);
    if (inChild) return inChild;
  }
  return null;
}

// --- Master-agent chat (Home) --------------------------------------------
// Wired to the streaming WebSocket (SPEC §7.2): the reply repaints live, a Stop button interrupts the
// turn mid-flight, and confirmation-gated proposals surface inline for the user to commit or discard.

function HomeChat({ model }: { model: string | null }): JSX.Element {
  const { turns, confirmations, activeAgent, streaming, send, interrupt, resolve } = useAgentChat();
  const [draft, setDraft] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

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
    <div className="grid h-full grid-rows-[auto_1fr_auto]">
      <header className="themed flex items-center justify-between border-b border-border px-6 py-4">
        <span className="text-sm text-muted">Home</span>
        <span className="flex items-center gap-2 text-xs text-faint">
          talking to <Tag>{activeAgent}</Tag>
        </span>
      </header>

      <div ref={scroller} className="overflow-y-auto px-6">
        <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-end gap-4 py-8">
          {turns.length === 0 ? (
            <Welcome model={model} />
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
            placeholder="Ask your workspace to do something…"
            className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-text placeholder:text-faint focus:outline-none"
          />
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
        <p className="mx-auto mt-2 max-w-2xl px-1 font-mono text-[0.7rem] text-faint">
          {pending.length > 0
            ? `${pending.length} action${pending.length > 1 ? "s" : ""} awaiting your confirmation`
            : "Enter to send · Shift+Enter for a new line"}
        </p>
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
          <Spinner label={turn.tool ? `using ${turn.tool}…` : "thinking…"} />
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
