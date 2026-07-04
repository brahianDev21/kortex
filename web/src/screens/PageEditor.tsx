// SPDX-License-Identifier: AGPL-3.0-or-later
// The block editor for one page (SPEC §8.3). Loads the live content, edits it in BlockNote, and autosaves
// the whole document back (PUT /pages/:id/content writes a `user` revision). Content is bridged to the
// backend's simplified block model by lib/blocks.ts. The editor is themed from our palette variables, so it
// repaints with the rest of the chrome.
import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import type { PartialBlock } from "@blocknote/core";
import "@blocknote/mantine/style.css";
import "../blocknote-theme.css";
import { api, type PageMeta } from "../lib/api";
import { docToBlockNote, blockNoteToDoc, type BNBlock, type Doc } from "../lib/blocks";
import { Spinner } from "../ui";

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

export function PageEditor({ page, onRenamed }: { page: PageMeta; onRenamed: () => void }): JSX.Element {
  const contentQ = useQuery({
    queryKey: ["page", page.id, "content"],
    queryFn: () => api.pageContent(page.id),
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
  // Remount the editor per page so each opens with its own content.
  return <EditorPane key={page.id} page={page} initialDoc={contentQ.data!} onRenamed={onRenamed} />;
}

function EditorPane({
  page,
  initialDoc,
  onRenamed,
}: {
  page: PageMeta;
  initialDoc: Doc;
  onRenamed: () => void;
}): JSX.Element {
  const initialContent = useMemo(() => {
    const blocks = docToBlockNote(initialDoc);
    return blocks.length ? (blocks as unknown as PartialBlock[]) : undefined;
  }, [initialDoc]);

  const editor = useCreateBlockNote({ initialContent });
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

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col px-6 py-8">
      <div className="flex items-baseline justify-between gap-4">
        <TitleField page={page} onRenamed={onRenamed} />
        <SaveBadge state={saveState} />
      </div>
      <div className="-mx-2 mt-4 flex-1">
        <BlockNoteView editor={editor} theme={EDITOR_THEME} onChange={scheduleSave} />
      </div>
    </div>
  );
}

function TitleField({ page, onRenamed }: { page: PageMeta; onRenamed: () => void }): JSX.Element {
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
      aria-label="Page title"
      className="w-full bg-transparent font-display text-2xl font-semibold tracking-tight text-text focus:outline-none"
    />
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
