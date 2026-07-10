// SPDX-License-Identifier: AGPL-3.0-or-later
// The workspace frame (SPEC §8.2, §8.3): a page-tree sidebar on the left; the main area shows the master
// chat (Home), a page in the block editor, or the trash. Selecting a page in the tree opens it; "Home"
// returns to the master-agent command surface.
import { useState } from "react";
import { type OnboardingStatus, type PageNode, type PageMeta } from "../lib/api";
import { useAuth } from "../state/auth";
import { useTree, useInvalidateTree } from "../lib/queries";
import { useAgentChat } from "../lib/useAgentChat";
import { Brand, Button, Tag, Spinner } from "../ui";
import { PageTree } from "./PageTree";
import { PageEditor } from "./PageEditor";
import { TrashPanel } from "./TrashPanel";
import { AgentChatPanel } from "./AgentChatPanel";
import { Dashboard } from "./Dashboard";
import { AgentManager } from "./AgentManager";
import { ImportNotion } from "./ImportNotion";
import { WidgetsPanel } from "./WidgetsPanel";

type View =
  | { kind: "home" }
  | { kind: "page"; id: string }
  | { kind: "trash" }
  | { kind: "dashboard" }
  | { kind: "agents" }
  | { kind: "import" };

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
          <NavItem label="Dashboard" active={view.kind === "dashboard"} onClick={() => setView({ kind: "dashboard" })} />
          <NavItem label="Agents" active={view.kind === "agents"} onClick={() => setView({ kind: "agents" })} />
          <NavItem label="Import" active={view.kind === "import"} onClick={() => setView({ kind: "import" })} />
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
        {view.kind === "home" && (
          <HomeChat model={status.defaultModel} onPageCreated={() => void invalidateTree()} />
        )}
        {view.kind === "dashboard" && <Dashboard onOpenAgents={() => setView({ kind: "agents" })} />}
        {view.kind === "agents" && <AgentManager />}
        {view.kind === "import" && <ImportNotion onDone={() => setView({ kind: "home" })} />}
        {view.kind === "trash" && <TrashPanel />}
        {view.kind === "page" &&
          (selectedPage ? (
            <PageEditor
              page={selectedPage}
              onRenamed={() => void invalidateTree()}
              onOpenPage={(id) => setView({ kind: "page", id })}
            />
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
// The chat transcript + composer are delegated to AgentChatPanel; Home only owns the header strip and
// the empty-state welcome copy.

function HomeChat({
  model,
  onPageCreated,
}: {
  model: string | null;
  onPageCreated: () => void;
}): JSX.Element {
  const chat = useAgentChat({ onPageCreated });
  return (
    <div className="grid h-full grid-rows-[auto_1fr]">
      <header className="themed flex items-center justify-between border-b border-border px-6 py-4">
        <span className="text-sm text-muted">Home</span>
        <span className="flex items-center gap-2 text-xs text-faint">
          talking to <Tag>{chat.activeAgent}</Tag>
        </span>
      </header>
      <div className="grid h-full min-h-0 grid-rows-[auto_1fr] overflow-y-auto">
        {/* Widgets live above the chat on Home (SPEC §8.2). Self-contained: owns its own localStorage
            state via useWidgets so the master chat below stays untouched. */}
        <WidgetsPanel />
        <AgentChatPanel chat={chat} emptyState={<Welcome model={model} />} />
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
