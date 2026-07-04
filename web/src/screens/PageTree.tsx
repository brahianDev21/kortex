// SPDX-License-Identifier: AGPL-3.0-or-later
// The page-tree sidebar (SPEC §8.3): select, create page/subpage, inline rename, delete-to-trash, and
// drag to reparent or reorder. Reordering reindexes the affected siblings (order steps of 10) so the new
// arrangement is exact; the backend rejects cycles, which we surface inline.
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type PageNode, type OwnershipQuestion } from "../lib/api";
import { useTree, useInvalidateTree } from "../lib/queries";
import { Spinner } from "../ui";

type Zone = "before" | "inside" | "after";

export function PageTree({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
}): JSX.Element {
  const treeQ = useTree();
  const invalidateTree = useInvalidateTree();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [drop, setDrop] = useState<{ id: string; zone: Zone } | null>(null);
  const [ownership, setOwnership] = useState<{ pageId: string; question: OwnershipQuestion } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dragId = useRef<string | null>(null);

  const tree = treeQ.data ?? [];

  function toggle(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function newPage(): Promise<void> {
    const { page } = await api.createPage("Untitled");
    await invalidateTree();
    onSelect(page.id);
  }

  async function newSubpage(parentId: string): Promise<void> {
    const { page, ownershipQuestion } = await api.createSubpage(parentId, "Untitled");
    setExpanded((prev) => new Set(prev).add(parentId));
    await invalidateTree();
    onSelect(page.id);
    if (ownershipQuestion) setOwnership({ pageId: page.id, question: ownershipQuestion });
  }

  async function remove(id: string): Promise<void> {
    await api.trashPage(id);
    await invalidateTree();
    void queryClient.invalidateQueries({ queryKey: ["trash"] });
  }

  async function drophandler(target: PageNode, zone: Zone): Promise<void> {
    const id = dragId.current;
    setDrop(null);
    dragId.current = null;
    if (!id || id === target.id) return;

    const newParent = zone === "inside" ? target.id : target.parentId;
    // Guard the cycle the server would reject anyway, so we don't half-apply a reorder.
    if (newParent && (newParent === id || isWithin(tree, id, newParent))) {
      setError("A page can’t be moved inside itself.");
      return;
    }
    setError(null);
    try {
      if (zone === "inside") {
        await api.movePage(id, target.id);
        setExpanded((prev) => new Set(prev).add(target.id));
      } else {
        const sibs = childrenOf(tree, newParent)
          .map((n) => n.id)
          .filter((sid) => sid !== id);
        const at = sibs.indexOf(target.id) + (zone === "after" ? 1 : 0);
        sibs.splice(at, 0, id);
        await Promise.all(sibs.map((sid, i) => api.movePage(sid, newParent, i * 10)));
      }
      await invalidateTree();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t move that page.");
      await invalidateTree();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-5">
        <p className="font-mono text-xs uppercase tracking-widest text-faint">Pages</p>
        <button
          type="button"
          onClick={() => void newPage()}
          aria-label="New page"
          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-text"
        >
          <PlusIcon />
        </button>
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {treeQ.isLoading ? (
          <div className="px-3 py-2">
            <Spinner label="Loading…" />
          </div>
        ) : tree.length === 0 ? (
          <p className="px-3 py-2 text-sm leading-relaxed text-muted">
            No pages yet. Add one, or ask the master agent to start it.
          </p>
        ) : (
          tree.map((node) => (
            <TreeRow
              key={node.id}
              node={node}
              depth={0}
              selectedId={selectedId}
              expanded={expanded}
              drop={drop}
              onSelect={onSelect}
              onToggle={toggle}
              onNewSubpage={(id) => void newSubpage(id)}
              onRemove={(id) => void remove(id)}
              onRename={async (id, title) => {
                await api.renamePage(id, title);
                await invalidateTree();
              }}
              dragId={dragId}
              setDrop={setDrop}
              onDrop={(t, z) => void drophandler(t, z)}
            />
          ))
        )}
        {error && (
          <p className="mt-1 px-3 text-xs text-accent" role="alert">
            {error}
          </p>
        )}
      </div>

      {ownership && (
        <OwnershipPrompt
          onChoose={async (choice) => {
            await api.resolveOwnership(ownership.pageId, choice);
            setOwnership(null);
          }}
          onDismiss={() => setOwnership(null)}
        />
      )}
    </div>
  );
}

interface RowProps {
  node: PageNode;
  depth: number;
  selectedId: string | null;
  expanded: Set<string>;
  drop: { id: string; zone: Zone } | null;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onNewSubpage: (id: string) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, title: string) => void;
  dragId: React.MutableRefObject<string | null>;
  setDrop: (d: { id: string; zone: Zone } | null) => void;
  onDrop: (target: PageNode, zone: Zone) => void;
}

function TreeRow(props: RowProps): JSX.Element {
  const { node, depth, selectedId, expanded, drop } = props;
  const [renaming, setRenaming] = useState(false);
  const hasChildren = node.children.length > 0;
  const isOpen = expanded.has(node.id);
  const isSelected = node.id === selectedId;
  const zone = drop?.id === node.id ? drop.zone : null;

  function onDragOver(e: React.DragEvent): void {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const z: Zone = y < rect.height * 0.25 ? "before" : y > rect.height * 0.75 ? "after" : "inside";
    props.setDrop({ id: node.id, zone: z });
  }

  return (
    <div>
      <div
        draggable={!renaming}
        onDragStart={() => (props.dragId.current = node.id)}
        onDragOver={onDragOver}
        onDragLeave={() => props.setDrop(null)}
        onDrop={() => zone && props.onDrop(node, zone)}
        onClick={() => props.onSelect(node.id)}
        style={{ paddingLeft: depth * 14 + 8 }}
        className={
          "group relative flex items-center gap-1 rounded pr-1.5 " +
          (isSelected ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2/60 hover:text-text") +
          (zone === "inside" ? " ring-1 ring-accent" : "")
        }
      >
        {zone === "before" && <DropLine position="top" />}
        {zone === "after" && <DropLine position="bottom" />}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            props.onToggle(node.id);
          }}
          aria-label={isOpen ? "Collapse" : "Expand"}
          className={"shrink-0 rounded p-0.5 " + (hasChildren ? "opacity-100" : "opacity-0")}
          tabIndex={hasChildren ? 0 : -1}
        >
          <Chevron open={isOpen} />
        </button>

        {renaming ? (
          <input
            autoFocus
            defaultValue={node.title}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== node.title) props.onRename(node.id, v);
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRenaming(false);
            }}
            className="my-0.5 w-full rounded border border-border bg-surface px-1.5 py-0.5 text-sm text-text focus:outline-none"
          />
        ) : (
          <span
            onDoubleClick={(e) => {
              e.stopPropagation();
              setRenaming(true);
            }}
            className="flex-1 truncate py-1 text-sm"
          >
            {node.title}
          </span>
        )}

        <span className="flex shrink-0 items-center opacity-0 group-hover:opacity-100">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              props.onNewSubpage(node.id);
            }}
            aria-label="Add subpage"
            className="rounded p-1 text-faint hover:text-text"
          >
            <PlusIcon />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              props.onRemove(node.id);
            }}
            aria-label="Move to trash"
            className="rounded p-1 text-faint hover:text-text"
          >
            <TrashIcon />
          </button>
        </span>
      </div>

      {isOpen &&
        node.children.map((child) => <TreeRow key={child.id} {...props} node={child} depth={depth + 1} />)}
    </div>
  );
}

function OwnershipPrompt({
  onChoose,
  onDismiss,
}: {
  onChoose: (choice: "parent" | "new") => void;
  onDismiss: () => void;
}): JSX.Element {
  return (
    <div className="border-t border-border bg-surface p-4">
      <p className="text-sm text-text">Who should own this new page?</p>
      <p className="mt-1 text-xs text-muted">
        The parent has an agent. It can own this page too, or give the page its own agent.
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => onChoose("parent")}
          className="rounded border border-border px-2.5 py-1 text-xs text-text hover:bg-surface-2"
        >
          Parent’s agent
        </button>
        <button
          type="button"
          onClick={() => onChoose("new")}
          className="rounded border border-border px-2.5 py-1 text-xs text-text hover:bg-surface-2"
        >
          New agent
        </button>
        <button type="button" onClick={onDismiss} className="ml-auto text-xs text-faint hover:text-muted">
          Later
        </button>
      </div>
    </div>
  );
}

// --- tree helpers ---------------------------------------------------------

function childrenOf(tree: PageNode[], parentId: string | null): PageNode[] {
  if (parentId === null) return tree;
  return findNode(tree, parentId)?.children ?? [];
}

function findNode(tree: PageNode[], id: string): PageNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const inChild = findNode(node.children, id);
    if (inChild) return inChild;
  }
  return null;
}

/** Is `nodeId` inside `ancestorId`'s subtree (used to block a move that would form a cycle)? */
function isWithin(tree: PageNode[], ancestorId: string, nodeId: string): boolean {
  const ancestor = findNode(tree, ancestorId);
  return ancestor ? findNode(ancestor.children, nodeId) !== null : false;
}

// --- tiny icons -----------------------------------------------------------

function Chevron({ open }: { open: boolean }): JSX.Element {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function TrashIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7h16M9 7V5h6v2m-8 0l1 12h8l1-12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DropLine({ position }: { position: "top" | "bottom" }): JSX.Element {
  return (
    <span
      className="pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-accent"
      style={{ [position]: -1 } as React.CSSProperties}
    />
  );
}
