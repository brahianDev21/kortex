// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Home view's Widgets section (SPEC §8.2). Each widget pins a slice of a page's structured table — the
// page content is fetched via the existing `api.pageContent(pageId)`, the table is located by id, and the
// filter (if any) is applied client-side using the same logic as the server's `query_table` tool. We do
// NOT add a separate query layer per widget (TanStack Query caches the page content anyway), so the only
// network cost is one `GET /pages/:id/versions/0` per unique pageId.
//
// The add-widget form is intentionally minimal: title, pageId, tableId, optional filter. Removing is one
// click per widget. The chat below the section is unchanged.

import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { applyWidgetFilter, useWidgets, type Widget, type WidgetFilter } from "../lib/useWidgets";
import { Button, Spinner, Tag, TextInput } from "../ui";

interface TableSlice {
  columns: { id: string; name: string }[];
  rows: { id: string; cells: Record<string, string> }[];
}

/** Locates a table block by id in a Doc (recursive), returns its columns+rows. Mirrors the shape of the
 *  server's `parseTableProps` (server/src/doc/document.ts) but returns null on a malformed page so a
 *  broken shape doesn't crash the whole Widgets section. */
function extractTable(
  doc: Array<{ id: string; type: string; props?: Record<string, unknown>; children?: unknown[] }> | null | undefined,
  tableId: string
): TableSlice | null {
  if (!doc) return null;
  const walk = (blocks: typeof doc): TableSlice | null => {
    for (const b of blocks) {
      if (b.id === tableId) {
        if (b.type !== "table") return null;
        const props = b.props ?? {};
        const cols = props.columns;
        const rows = props.rows;
        if (!Array.isArray(cols) || !Array.isArray(rows)) return null;
        const columns: { id: string; name: string }[] = [];
        for (const c of cols) {
          if (!c || typeof c !== "object") continue;
          const cc = c as { id?: unknown; name?: unknown };
          if (typeof cc.id === "string" && typeof cc.name === "string") columns.push({ id: cc.id, name: cc.name });
        }
        const parsedRows: { id: string; cells: Record<string, string> }[] = [];
        for (const r of rows) {
          if (!r || typeof r !== "object") continue;
          const rr = r as { id?: unknown; cells?: unknown };
          if (typeof rr.id !== "string" || !rr.cells || typeof rr.cells !== "object") continue;
          const cells: Record<string, string> = {};
          for (const [k, v] of Object.entries(rr.cells as Record<string, unknown>)) {
            cells[k] = typeof v === "string" ? v : String(v ?? "");
          }
          parsedRows.push({ id: rr.id, cells });
        }
        return { columns, rows: parsedRows };
      }
      if (Array.isArray(b.children)) {
        const inner = walk(b.children as typeof doc);
        if (inner) return inner;
      }
    }
    return null;
  };
  return walk(doc);
}

/** Per-page fetch — TanStack Query dedupes by `pageId`, so multiple widgets on the same page share one
 *  request. Lives next to the panel so the query key namespace is owned locally. */
function useWidgetDoc(pageId: string) {
  return useQuery({
    queryKey: ["widget-doc", pageId],
    queryFn: () => api.pageContent(pageId),
    enabled: !!pageId,
  });
}

function WidgetCard({
  widget,
  onRemove,
}: {
  widget: Widget;
  onRemove: (id: string) => void;
}): JSX.Element {
  const q = useWidgetDoc(widget.pageId);
  const slice = q.data ? extractTable(q.data, widget.tableId) : null;
  const filtered = slice ? applyWidgetFilter(slice.rows, widget.filter) : [];
  const filterLabel = widget.filter
    ? `${widget.filter.op} ${widget.filter.columnId} = "${widget.filter.value}"`
    : null;

  return (
    <section className="themed rounded border border-border bg-surface p-4">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium text-text">{widget.title}</h3>
          <p className="mt-0.5 truncate font-mono text-[0.7rem] text-faint">
            page {widget.pageId.slice(0, 8)} · table {widget.tableId.slice(0, 8)}
            {filterLabel ? <> · {filterLabel}</> : null}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRemove(widget.id)}
          className="text-xs text-faint hover:text-muted"
          aria-label={`Remove widget ${widget.title}`}
        >
          Remove
        </button>
      </header>
      <div className="mt-3">
        {q.isLoading && <Spinner label="Loading…" />}
        {q.error && <p className="text-xs text-muted">Couldn't load this page.</p>}
        {q.data && !slice && (
          <p className="text-xs text-muted">
            <Tag>not a table</Tag> block <code className="font-mono">{widget.tableId}</code> wasn't found or isn't a table.
          </p>
        )}
        {slice && filtered.length === 0 && <p className="text-xs text-muted">No rows match.</p>}
        {slice && filtered.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead>
                <tr className="text-faint">
                  {slice.columns.map((c) => (
                    <th key={c.id} className="border-b border-border px-2 py-1 font-mono font-normal">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id} className="text-text">
                    {slice.columns.map((c) => (
                      <td key={c.id} className="border-b border-border px-2 py-1 align-top">
                        {r.cells[c.id] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function AddWidgetForm({ onAdd }: { onAdd: (w: Omit<Widget, "id">) => void }): JSX.Element {
  const [title, setTitle] = useState("");
  const [pageId, setPageId] = useState("");
  const [tableId, setTableId] = useState("");
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] = useState<"equals" | "contains">("contains");
  const [filterValue, setFilterValue] = useState("");

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!title.trim() || !pageId.trim() || !tableId.trim()) return;
    const filter: WidgetFilter | undefined =
      filterColumn.trim() && filterValue.trim()
        ? { columnId: filterColumn.trim(), op: filterOp, value: filterValue.trim() }
        : undefined;
    onAdd({
      title: title.trim(),
      pageId: pageId.trim(),
      tableId: tableId.trim(),
      filter,
    });
    setTitle("");
    setPageId("");
    setTableId("");
    setFilterColumn("");
    setFilterValue("");
  };

  return (
    <form onSubmit={submit} className="themed rounded border border-border bg-surface p-4">
      <h3 className="text-sm font-medium text-text">Add widget</h3>
      <p className="mt-1 text-xs text-muted">
        Pin a slice of any page's structured table onto Home. Filters mirror the agent's
        <code className="mx-1 rounded bg-surface-2 px-1 font-mono text-[0.7rem]">query_table</code>
        tool.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted">
          Title
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Unpaid bills" />
        </label>
        <label className="text-xs text-muted">
          Page id
          <TextInput mono value={pageId} onChange={(e) => setPageId(e.target.value)} placeholder="cl…" />
        </label>
        <label className="text-xs text-muted">
          Table block id
          <TextInput mono value={tableId} onChange={(e) => setTableId(e.target.value)} placeholder="t_bills" />
        </label>
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-1 text-xs text-muted">
            Op
            <select
              value={filterOp}
              onChange={(e) => setFilterOp(e.target.value as "equals" | "contains")}
              className="w-full rounded border border-border bg-surface px-2 py-2 text-sm text-text"
            >
              <option value="contains">contains</option>
              <option value="equals">equals</option>
            </select>
          </label>
          <label className="col-span-2 text-xs text-muted">
            Column id
            <TextInput
              mono
              value={filterColumn}
              onChange={(e) => setFilterColumn(e.target.value)}
              placeholder="c_name (optional)"
            />
          </label>
        </div>
        <label className="text-xs text-muted sm:col-span-2">
          Value
          <TextInput
            value={filterValue}
            onChange={(e) => setFilterValue(e.target.value)}
            placeholder="(optional)"
          />
        </label>
      </div>
      <div className="mt-3 flex justify-end">
        <Button type="submit" variant="primary" disabled={!title.trim() || !pageId.trim() || !tableId.trim()}>
          Add
        </Button>
      </div>
    </form>
  );
}

export function WidgetsPanel(): JSX.Element {
  const { widgets, addWidget, removeWidget } = useWidgets();
  // One shared prefetch per unique pageId so multiple widgets on the same page collapse into one
  // request. `useQueries` triggers fetches eagerly as a side effect — the per-widget `useWidgetDoc`
  // call dedupes onto this same query key.
  const uniquePageIds = useMemo(() => Array.from(new Set(widgets.map((w) => w.pageId))), [widgets]);
  useQueries({
    queries: uniquePageIds.map((id) => ({
      queryKey: ["widget-doc", id],
      queryFn: () => api.pageContent(id),
    })),
  });

  return (
    <section aria-label="Widgets" className="border-b border-border bg-surface-2/40 px-6 py-5">
      <header className="mb-3 flex items-baseline justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-text">Widgets</h2>
          <p className="mt-0.5 text-xs text-muted">
            Pinned slices of pages. Stored locally on this device only — no backend schema.
          </p>
        </div>
        <span className="text-[0.7rem] text-faint">
          {widgets.length} widget{widgets.length === 1 ? "" : "s"}
        </span>
      </header>
      {widgets.length === 0 ? (
        <p className="rounded border border-dashed border-border bg-surface px-4 py-6 text-center text-sm text-muted">
          No widgets yet — add one below to pin a slice of a table here.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {widgets.map((w) => (
            <WidgetCard key={w.id} widget={w} onRemove={removeWidget} />
          ))}
        </div>
      )}
      <div className="mt-4">
        <AddWidgetForm onAdd={addWidget} />
      </div>
    </section>
  );
}
