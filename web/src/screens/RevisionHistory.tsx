// SPDX-License-Identifier: AGPL-3.0-or-later
// Revision-history drawer for one page (SPEC §6, §13). Lists the recorded edits newest-first (who made
// each — you or an agent — with its one-line summary and time), lets you undo the last edit, and preview
// then restore any earlier version. History is a reverse-diff chain (CLAUDE.md §6): the live document is
// `Page.content` and each revision steps it back one version. "Restore version N" therefore reconstructs
// that version and writes it back as a new edit (PUT /content) — it never rewrites history, so the chain
// and the audit trail stay intact. All actions reuse existing tested endpoints; nothing here is destructive
// beyond what the confirm-gated restore/undo do explicitly.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type PageRevision } from "../lib/api";
import type { Doc, DocBlock } from "../lib/blocks";
import { Button, Spinner, Tag } from "../ui";

export function RevisionHistory({
  pageId,
  onClose,
  onReload,
}: {
  pageId: string;
  onClose: () => void;
  onReload: () => Promise<void>;
}): JSX.Element {
  const queryClient = useQueryClient();
  const revsQ = useQuery({ queryKey: ["revisions", pageId], queryFn: () => api.listRevisions(pageId) });
  // `preview` is the list index of the revision whose earlier state we're previewing (null = none).
  const [preview, setPreview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function afterMutation(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: ["revisions", pageId] });
    await onReload();
    setPreview(null);
  }

  async function undoLast(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api.undoPage(pageId);
      await afterMutation();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn’t undo the last edit.");
    } finally {
      setBusy(false);
    }
  }

  // Restore the state *before* the edit at list index `i`. The list is newest-first and version 0 is the
  // live head, so that state is `stepsBack = i + 1`.
  async function restore(i: number): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const doc = await api.pageVersion(pageId, i + 1);
      await api.saveContent(pageId, doc);
      await afterMutation();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn’t restore that version.");
    } finally {
      setBusy(false);
    }
  }

  const revisions = revsQ.data ?? [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      {/* Backdrop — click to dismiss. */}
      <button
        type="button"
        aria-label="Close history"
        onClick={onClose}
        className="absolute inset-0 bg-black/30"
      />
      <aside className="themed relative flex h-full w-96 max-w-full flex-col border-l border-border bg-surface shadow-xl">
        <header className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="font-display text-lg font-semibold tracking-tight">History</h2>
          <button type="button" onClick={onClose} className="text-sm text-faint hover:text-muted">
            Close
          </button>
        </header>

        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
          <span className="text-xs text-muted">
            {revisions.length} edit{revisions.length === 1 ? "" : "s"} recorded
          </span>
          <Button
            variant="ghost"
            onClick={() => void undoLast()}
            disabled={busy || revisions.length === 0}
          >
            Undo last edit
          </Button>
        </div>

        {error && (
          <p className="border-b border-border bg-surface-2 px-5 py-2 text-xs text-muted">{error}</p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {revsQ.isLoading ? (
            <div className="px-5 py-8">
              <Spinner label="Loading history…" />
            </div>
          ) : revisions.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-faint">
              No edits yet. Changes you or an agent make will appear here.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {revisions.map((rev, i) => (
                <li key={rev.id} className="px-5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Tag>{authorLabel(rev)}</Tag>
                        {i === 0 && <span className="text-[0.7rem] text-faint">latest</span>}
                      </div>
                      <p className="mt-1 truncate text-sm text-text">{rev.summary ?? "Edited"}</p>
                      <p className="mt-0.5 font-mono text-[0.7rem] text-faint">{formatTime(rev.createdAt)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPreview(preview === i ? null : i)}
                      className="shrink-0 text-xs text-faint hover:text-muted"
                    >
                      {preview === i ? "Hide" : "Preview"}
                    </button>
                  </div>

                  {preview === i && (
                    <div className="mt-3 rounded-lg border border-border bg-surface-2 p-3">
                      <p className="mb-2 text-[0.7rem] text-faint">State before this edit</p>
                      <VersionPreview pageId={pageId} stepsBack={i + 1} />
                      <div className="mt-3 flex justify-end">
                        <Button onClick={() => void restore(i)} disabled={busy}>
                          Restore this version
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

function authorLabel(rev: PageRevision): string {
  if (rev.author === "agent") return rev.agentProfileId ?? "agent";
  return "You";
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

// A read-only, text-only glimpse of an earlier version — enough to recognise it before restoring, without
// mounting a second editor. Mirrors the agent's outline view (SPEC §7.2): block text, indented by nesting.
function VersionPreview({ pageId, stepsBack }: { pageId: string; stepsBack: number }): JSX.Element {
  const versionQ = useQuery({
    queryKey: ["version", pageId, stepsBack],
    queryFn: () => api.pageVersion(pageId, stepsBack),
  });

  if (versionQ.isLoading) return <Spinner label="Loading…" />;
  if (versionQ.isError) return <p className="text-xs text-muted">Couldn’t load this version.</p>;

  const lines = outline(versionQ.data ?? []);
  if (lines.length === 0) return <p className="text-xs text-faint">(empty page)</p>;
  return (
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[0.7rem] leading-relaxed text-muted">
      {lines.join("\n")}
    </pre>
  );
}

/** Flatten a Doc to indented plaintext lines, skipping blocks with no text. */
function outline(doc: Doc, depth = 0): string[] {
  const out: string[] = [];
  for (const block of doc) {
    const text = (block.text ?? "").trim();
    if (text) out.push("  ".repeat(depth) + text);
    if (block.children?.length) out.push(...outline(block.children as DocBlock[], depth + 1));
  }
  return out;
}
