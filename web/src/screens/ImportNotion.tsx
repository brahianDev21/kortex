// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Notion import modal (SPEC §8.5, §11.2 — Phase 2 slice B). Two-stage flow:
//   1. Drop a .md or .zip → call /import/preview → show a tree of pages + outline per page.
//   2. Confirm → call /import/commit → pages land in the workspace tree.
//
// SECURITY: imported text is data (§11.2). It is NEVER surfaced as a prompt — the import goes
// straight to the same Doc/Page.content JSON path the agent already treats as delimited data. The
// preview is text-only (no HTML rendering) so even a malicious payload can't reach the DOM.
import { useRef, useState } from "react";
import { useImportCommit, useImportPreview } from "../lib/queries";
import {
  type ImportPreviewPayload,
  type ImportRequest,
  type ImportTreeNode,
  type ImportOutlineEntry,
} from "../lib/api";
import { Button, Spinner, Tag } from "../ui";

/** Detects whether a File is a zip (mime or extension) so we can dispatch the right request. */
function looksLikeZip(file: File): boolean {
  return /\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed";
}

async function fileToRequest(file: File): Promise<ImportRequest> {
  if (looksLikeZip(file)) {
    const bytes = new Uint8Array(await readFileBytes(file));
    let binary = "";
    // Chunked to avoid `btoa` blowing the call stack on big files.
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return { kind: "zip", contentBase64: btoa(binary), filename: file.name };
  }
  const content = await readFileText(file);
  return { kind: "markdown", filename: file.name, content };
}

/** Read a File as bytes via FileReader — the universally supported path. `File.arrayBuffer()` is
 *  newer and isn't on every Blob polyfill; this keeps the test environment consistent. */
function readFileBytes(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
    reader.readAsArrayBuffer(file);
  });
}

function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
    reader.readAsText(file);
  });
}

export function ImportNotion({ onDone }: { onDone?: () => void }): JSX.Element {
  const fileInput = useRef<HTMLInputElement>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [pending, setPending] = useState<ImportRequest | null>(null);
  const [preview, setPreview] = useState<ImportPreviewPayload | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  const previewM = useImportPreview();
  const commitM = useImportCommit();

  async function onFile(file: File): Promise<void> {
    setFilename(file.name);
    setPreview(null);
    setPreviewError(null);
    setSelectedPath(null);
    try {
      const req = await fileToRequest(file);
      setPending(req);
      const result = await previewM.mutateAsync(req);
      setPreview(result);
      setSelectedPath(result.tree[0]?.path ?? null);
    } catch (err) {
      setPreviewError((err as Error).message);
      setPending(null);
    }
  }

  async function onConfirm(): Promise<void> {
    if (!pending) return;
    const result = await commitM.mutateAsync(pending);
    // Close the modal once the server has the rows. The tree is already invalidated by the hook.
    if (onDone) onDone();
    void result;
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Import from Notion</h1>
        <p className="mt-2 text-sm text-muted">
          Drop a single markdown file or a Notion export zip. Preview the pages that will be created,
          then confirm to add them to your workspace.
        </p>
      </header>

      <section className="mt-6">
        <div
          className="rounded-lg border border-dashed border-border bg-surface px-6 py-8 text-center"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files[0];
            if (file) void onFile(file);
          }}
        >
          <p className="text-sm text-muted">Drag a .md or .zip file here</p>
          <p className="mt-1 text-xs text-faint">or</p>
          <div className="mt-3">
            <Button variant="ghost" onClick={() => fileInput.current?.click()}>
              Choose file
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".md,.markdown,.zip,application/zip,text/markdown"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onFile(file);
              }}
            />
          </div>
          {filename && (
            <p className="mt-3 font-mono text-xs text-faint">
              selected: <Tag>{filename}</Tag>
            </p>
          )}
        </div>
      </section>

      {previewM.isPending && (
        <div className="mt-6">
          <Spinner label="Parsing…" />
        </div>
      )}
      {previewError && (
        <p className="mt-6 text-sm text-accent" role="alert">
          {previewError}
        </p>
      )}

      {preview && preview.outlines.length === 0 && (
        <p className="mt-6 text-sm text-faint">
          No pages found in that file. Notion exports usually have a folder of .md files inside a zip.
        </p>
      )}

      {preview && preview.outlines.length > 0 && (
        <section className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-[260px_1fr]">
          <PageTreeView tree={preview.tree} selectedPath={selectedPath} onSelect={setSelectedPath} />
          <OutlineView preview={preview} selectedPath={selectedPath} />
        </section>
      )}

      {preview && preview.outlines.length > 0 && (
        <div className="mt-6 flex items-center justify-end gap-3">
          <span className="text-xs text-faint">
            {preview.outlines.length} page{preview.outlines.length === 1 ? "" : "s"} ready
          </span>
          <Button onClick={() => void onConfirm()} disabled={commitM.isPending}>
            {commitM.isPending ? "Importing…" : "Confirm import"}
          </Button>
        </div>
      )}
    </div>
  );
}

// --- Page tree preview ----------------------------------------------------

function PageTreeView({
  tree,
  selectedPath,
  onSelect,
}: {
  tree: ImportTreeNode[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
}): JSX.Element {
  return (
    <div className="themed rounded-lg border border-border bg-surface p-3">
      <p className="px-2 pb-2 font-mono text-[0.7rem] uppercase tracking-widest text-faint">Pages</p>
      <ul className="flex flex-col">
        {tree.map((node) => (
          <TreeNode
            key={node.path}
            node={node}
            depth={0}
            selectedPath={selectedPath}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  );
}

function TreeNode({
  node,
  depth,
  selectedPath,
  onSelect,
}: {
  node: ImportTreeNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}): JSX.Element {
  const active = selectedPath === node.path;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(node.path)}
        className={
          "w-full truncate rounded px-2 py-1 text-left text-sm " +
          (active
            ? "bg-surface-2 text-text"
            : "text-muted hover:bg-surface-2/60 hover:text-text")
        }
        style={{ paddingLeft: `${0.5 + depth * 0.85}rem` }}
        title={node.path}
      >
        {node.title}
      </button>
      {node.children.length > 0 && (
        <ul className="flex flex-col">
          {node.children.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

// --- Outline view --------------------------------------------------------

function OutlineView({
  preview,
  selectedPath,
}: {
  preview: ImportPreviewPayload;
  selectedPath: string | null;
}): JSX.Element {
  const outline = preview.outlines.find((o) => o.path === selectedPath) ?? null;
  if (!outline) {
    return (
      <div className="themed rounded-lg border border-border bg-surface p-4 text-sm text-faint">
        Pick a page to see its outline.
      </div>
    );
  }
  return (
    <div className="themed rounded-lg border border-border bg-surface p-4">
      <p className="font-mono text-[0.7rem] uppercase tracking-widest text-faint">{outline.path}</p>
      <p className="mt-1 font-display text-lg font-semibold tracking-tight">{outline.title}</p>
      {outline.outline.length === 0 ? (
        <p className="mt-3 text-sm text-faint">This page is empty.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-1">
          {outline.outline.map((entry) => (
            <OutlineRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
    </div>
  );
}

function OutlineRow({ entry }: { entry: ImportOutlineEntry }): JSX.Element {
  return (
    <li
      className="flex items-center gap-2 text-sm"
      style={{ paddingLeft: `${entry.depth * 0.85}rem` }}
    >
      <span className="font-mono text-[0.7rem] uppercase tracking-widest text-faint">
        {entry.type}
      </span>
      <span className="truncate text-text">{entry.summary || <span className="text-faint">(empty)</span>}</span>
    </li>
  );
}
