// SPDX-License-Identifier: AGPL-3.0-or-later
// The block editor for one page (SPEC §8.3). Loads the live content, edits it in BlockNote, and autosaves
// the whole document back (PUT /pages/:id/content writes a `user` revision). Content is bridged to the
// backend's simplified block model by lib/blocks.ts. The editor is themed from our palette variables, so it
// repaints with the rest of the chrome.
//
// The page-scoped `useAgentChat` is owned HERE (not inside the assistant drawer) so the editor knows when
// the page agent is mid-turn — SPEC §7.2 requires the user be visibly prevented from silently editing
// under the agent, which we express as `editable={!locked}` on <BlockNoteView> plus a banner near the
// title that names the active agent and points the user at the chat to interrupt.
import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCreateBlockNote,
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import {
  BlockNoteSchema,
  defaultBlockSpecs,
  filterSuggestionItems,
  // Named `…ForSlashMenu` since 0.51 (it was `insertOrUpdateBlock` in earlier releases).
  insertOrUpdateBlockForSlashMenu,
  type PartialBlock,
} from "@blocknote/core";
import "@blocknote/mantine/style.css";
import "../blocknote-theme.css";
import { api, type PageMeta } from "../lib/api";
import { docToBlockNote, blockNoteToDoc, type BNBlock, type Doc } from "../lib/blocks";
import { type AgentChat, useAgentChat } from "../lib/useAgentChat";
import { useInvalidateTree } from "../lib/queries";
import { Button, Spinner, Tag } from "../ui";
import { AgentChatPanel } from "./AgentChatPanel";
import { RevisionHistory } from "./RevisionHistory";
import { createPageLinkSpec, type NavigateToPage } from "./PageLinkBlock";
import { createTaskDatabaseSpec, type TaskDbContext } from "./TaskDatabaseBlock";
import { createGymRoutineSpec } from "./GymRoutineBlock";

// Every colour is a reference to our palette tokens, so switching palette repaints the editor too.
const EDITOR_THEME = {
  colors: {
    editor: { text: "var(--color-text)", background: "transparent" },
    menu: { text: "var(--color-text)", background: "var(--color-surface)" },
    tooltip: { text: "var(--color-text)", background: "var(--color-surface-2)" },
    hovered: { text: "var(--color-text)", background: "var(--color-surface-2)" },
    selected: { text: "var(--color-accent-contrast)", background: "var(--color-accent)" },
    disabled: { text: "var(--color-faint)", background: "var(--color-surface-2)" },
    shadow: "rgba(0, 0, 0, 0.3)",
    border: "var(--color-border)",
    sideMenu: "var(--color-faint)",
  },
  borderRadius: 8,
  fontFamily: "var(--font-sans)",
} as const;

type SaveState = "idle" | "saving" | "saved";

export function PageEditor({
  page,
  onRenamed,
  onOpenPage,
}: {
  page: PageMeta;
  onRenamed: () => void;
  /** Navigate to another page — fired when a `pageLink` block in this page's body is clicked. */
  onOpenPage: NavigateToPage;
}): JSX.Element {
  const queryClient = useQueryClient();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const invalidateTree = useInvalidateTree();
  // Bumped after an undo/restore to force the editor to remount from the refetched content — BlockNote
  // holds its own state, so a bare query refetch alone won't repaint it.
  const [reloadNonce, setReloadNonce] = useState(0);

  const contentQ = useQuery({
    queryKey: ["page", page.id, "content"],
    queryFn: () => api.pageContent(page.id),
  });

  const reload = useCallback(async () => {
    // invalidateQueries resolves after the refetch settles, so the new content is in cache before we
    // change the remount key below.
    await queryClient.invalidateQueries({ queryKey: ["page", page.id, "content"] });
    setReloadNonce((n) => n + 1);
  }, [queryClient, page.id]);

  // One chat instance per page, shared between the editor and the assistant drawer (SPEC §7.2). Owning
  // it up here — not inside the drawer — is what lets `EditorPane` derive `locked = chat.streaming` and
  // render `editable={!locked}` on <BlockNoteView> with a visible "agent is editing…" affordance. The
  // WS connection itself is still lazy (AgentStreamClient only opens on `send`/`interrupt`), so this
  // does not eager-connect just because the user opened a page.
  const chat = useAgentChat({
    pageId: page.id,
    initialAgent: "page agent",
    onTurnComplete: () => {
      // The terminal reply may have committed edits on the server; remount the editor so the user
      // sees them. Triggered regardless of whether the assistant drawer is currently open.
      void reload();
    },
    onPageCreated: () => void invalidateTree(),
  });

  if (contentQ.isLoading) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner label="Opening…" />
      </div>
    );
  }
  if (contentQ.isError) {
    return (
      <div className="grid h-full place-items-center px-6 text-center text-muted">
        Couldn’t open this page. {(contentQ.error as Error).message}
      </div>
    );
  }
  // Remount the editor per page (and per reload) so each opens with its own content.
  return (
    <>
      <EditorPane
        key={`${page.id}:${reloadNonce}`}
        page={page}
        initialDoc={contentQ.data!}
        chat={chat}
        onRenamed={onRenamed}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenAssistant={() => setAssistantOpen(true)}
        onOpenPage={onOpenPage}
        onTreeChanged={() => void invalidateTree()}
      />
      {historyOpen && (
        <RevisionHistory pageId={page.id} onClose={() => setHistoryOpen(false)} onReload={reload} />
      )}
      {assistantOpen && <PageAssistant chat={chat} onClose={() => setAssistantOpen(false)} />}
    </>
  );
}

function EditorPane({
  page,
  initialDoc,
  chat,
  onRenamed,
  onOpenHistory,
  onOpenAssistant,
  onOpenPage,
  onTreeChanged,
}: {
  page: PageMeta;
  initialDoc: Doc;
  chat: AgentChat;
  onRenamed: () => void;
  onOpenHistory: () => void;
  onOpenAssistant: () => void;
  onOpenPage: NavigateToPage;
  onTreeChanged: () => void;
}): JSX.Element {
  // SPEC §7.2 — while the page agent is mid-turn the section is locked read-only for the user. We
  // derive `locked` from `chat.streaming` so the same signal that drives the assistant's Stop button
  // also disables the editor and surfaces the "agent is editing…" affordance below.
  const locked = chat.streaming;
  const initialContent = useMemo(() => {
    const blocks = docToBlockNote(initialDoc);
    return blocks.length ? (blocks as unknown as PartialBlock[]) : undefined;
  }, [initialDoc]);

  // BlockNote owns the lifecycle of block components, so the navigate callback reaches `pageLink` through
  // a ref instead of a prop. Kept fresh on every render; the schema itself is built once.
  const navRef = useRef<NavigateToPage>(onOpenPage);
  navRef.current = onOpenPage;

  // The `taskDatabase` block needs the current page id (to stamp `sourcePageId` on tasks it creates) but
  // BlockNote instantiates block components itself — so, like `navRef`, it reaches the block via a ref.
  const taskCtxRef = useRef<TaskDbContext>({ pageId: page.id });
  taskCtxRef.current = { pageId: page.id };

  const schema = useMemo(
    () =>
      BlockNoteSchema.create({
        blockSpecs: {
          ...defaultBlockSpecs,
          // 0.51's `createReactBlockSpec` returns a factory — call it to get the spec.
          pageLink: createPageLinkSpec(navRef)(),
          taskDatabase: createTaskDatabaseSpec(taskCtxRef)(),
          gymRoutine: createGymRoutineSpec()(),
        },
      }),
    []
  );

  const editor = useCreateBlockNote({
    initialContent,
    schema,
    // Enable the built-in table block (SPEC §7.1 — Phase 2 structured tables). The default schema ships with
    // paragraph/headings/lists/etc. but tables are opt-in; without this flag, an agent-built table would
    // render as the unknown-block fallback.
    tables: { headers: true },
  });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const save = useCallback(async () => {
    const doc = blockNoteToDoc(editor.document as unknown as BNBlock[]);
    try {
      await api.saveContent(page.id, doc);
      setSaveState("saved");
    } catch {
      setSaveState("idle"); // a transient failure; the next keystroke reschedules a save
    }
  }, [editor, page.id]);

  const scheduleSave = useCallback(() => {
    setSaveState("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 800);
  }, [save]);

  /**
   * "New subpage" — the in-editor counterpart to the sidebar's `+` and to the page agent's
   * `create_subpage` tool. Creates the page, drops a `pageLink` block at the cursor, and refreshes the
   * tree. Ownership resolves to `parent` for the same reason the agent's tool does: this page is the
   * unambiguous owner of a child created from inside it, so there is nothing to ask the user.
   */
  const insertSubpage = useCallback(async () => {
    const { page: created, ownershipQuestion } = await api.createSubpage(page.id, "Untitled");
    if (ownershipQuestion) await api.resolveOwnership(created.id, "parent");
    insertOrUpdateBlockForSlashMenu(editor, {
      type: "pageLink",
      props: { pageId: created.id, title: created.title },
    });
    onTreeChanged();
    scheduleSave();
  }, [editor, page.id, onTreeChanged, scheduleSave]);

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col px-6 py-8">
      <div className="flex items-baseline justify-between gap-4">
        <TitleField page={page} onRenamed={onRenamed} disabled={locked} />
        <div className="flex shrink-0 items-center gap-3">
          <SaveBadge state={saveState} />
          <Button variant="ghost" onClick={onOpenAssistant}>
            Assistant
          </Button>
          <Button variant="ghost" onClick={onOpenHistory}>
            History
          </Button>
        </div>
      </div>
      {locked && <LockBanner activeAgent={chat.activeAgent} onOpenAssistant={onOpenAssistant} />}
      <div className="-mx-2 mt-4 flex-1">
        {/* The default slash menu is replaced so we can append "New subpage" to it.
            `editable={!locked}` honours SPEC §7.2: the section is read-only while the page agent is
            mid-turn, so the user can't silently type over edits the agent is committing. */}
        <BlockNoteView
          editor={editor}
          theme={EDITOR_THEME}
          editable={!locked}
          onChange={scheduleSave}
          slashMenu={false}
        >
          <SuggestionMenuController
            triggerCharacter="/"
            getItems={async (query) =>
              filterSuggestionItems(
                [
                  ...getDefaultReactSlashMenuItems(editor),
                  {
                    title: "New subpage",
                    subtext: "Create a page nested under this one and link it here",
                    aliases: ["subpage", "child", "nested"],
                    group: "Basic blocks",
                    onItemClick: () => void insertSubpage(),
                  },
                  {
                    title: "Task database",
                    subtext: "A daily/weekly/monthly calendar of to-do tasks",
                    aliases: ["task", "todo", "to-do", "calendar", "database"],
                    group: "Basic blocks",
                    onItemClick: () => {
                      insertOrUpdateBlockForSlashMenu(editor, {
                        type: "taskDatabase",
                        props: { dbType: "general" },
                      });
                      scheduleSave();
                    },
                  },
                  {
                    title: "Gym routine",
                    subtext: "A filterable table of workout exercises grouped by day",
                    aliases: ["gym", "workout", "routine", "exercise", "training"],
                    group: "Basic blocks",
                    onItemClick: () => {
                      insertOrUpdateBlockForSlashMenu(editor, {
                        type: "gymRoutine",
                        props: { rows: [] },
                      });
                      scheduleSave();
                    },
                  },
                ],
                query
              )
            }
          />
        </BlockNoteView>
      </div>
    </div>
  );
}

function TitleField({
  page,
  onRenamed,
  disabled,
}: {
  page: PageMeta;
  onRenamed: () => void;
  /** While the agent is editing, the title input is also read-only — same lock as the body. */
  disabled?: boolean;
}): JSX.Element {
  async function commit(e: React.FocusEvent<HTMLInputElement> | React.KeyboardEvent<HTMLInputElement>): Promise<void> {
    const value = (e.target as HTMLInputElement).value.trim();
    if (value && value !== page.title) {
      await api.renamePage(page.id, value);
      onRenamed();
    }
  }
  return (
    <input
      defaultValue={page.title}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      readOnly={disabled}
      aria-label="Page title"
      className="w-full bg-transparent font-display text-2xl font-semibold tracking-tight text-text focus:outline-none disabled:cursor-not-allowed disabled:opacity-70"
    />
  );
}

/**
 * Visible "an agent is editing this page" affordance (SPEC §7.2). Rendered only while `chat.streaming`
 * is true; points the user at the assistant drawer (or the Stop button once it's open) so they know how
 * to interrupt. Uses the same Tag + muted/faint atoms and palette vars as the rest of the chrome.
 */
function LockBanner({
  activeAgent,
  onOpenAssistant,
}: {
  activeAgent: string;
  onOpenAssistant: () => void;
}): JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-4 flex items-center justify-between gap-3 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-muted"
    >
      <span className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
        <Tag>{activeAgent}</Tag>
        <span>is editing this page — send a message to interrupt</span>
      </span>
      <Button variant="ghost" onClick={onOpenAssistant}>
        Open assistant
      </Button>
    </div>
  );
}

function SaveBadge({ state }: { state: SaveState }): JSX.Element | null {
  if (state === "idle") return null;
  return (
    <span className="shrink-0 font-mono text-[0.7rem] text-faint">
      {state === "saving" ? "Saving…" : "Saved"}
    </span>
  );
}

// Per-page agent assistant drawer (SPEC §7.2). The chat instance is owned by the parent `PageEditor`
// (so the editor can derive its locked/editable state from the same hook), and is passed in here — the
// drawer is purely presentation now. The page reloads on terminal `reply` so any edits the agent
// committed become visible in the editor. Mirrors RevisionHistory's shell so History and Assistant
// feel like siblings.
function PageAssistant({ chat, onClose }: { chat: AgentChat; onClose: () => void }): JSX.Element {
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      {/* Backdrop — click to dismiss. */}
      <button
        type="button"
        aria-label="Close assistant"
        onClick={onClose}
        className="absolute inset-0 bg-black/30"
      />
      <aside className="themed relative flex h-full w-96 max-w-full flex-col border-l border-border bg-surface shadow-xl">
        <header className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="font-display text-lg font-semibold tracking-tight">Assistant</h2>
          <button type="button" onClick={onClose} className="text-sm text-faint hover:text-muted">
            Close
          </button>
        </header>
        <div className="flex items-center gap-2 border-b border-border px-5 py-2 text-xs text-faint">
          talking to <Tag>{chat.activeAgent}</Tag>
        </div>
        <div className="min-h-0 flex-1">
          <AgentChatPanel chat={chat} placeholder="Ask this page's agent to edit it…" />
        </div>
      </aside>
    </div>
  );
}
