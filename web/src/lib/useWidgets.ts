// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Home Widgets (SPEC §8.2 — customizable main-page widgets). A widget pins a slice of one page's structured
// table onto the Home view: title, pageId, tableId, and an optional row filter. Configs persist to
// localStorage only — there is no backend persistence on purpose (SPEC §8.2 keeps widgets as a personal
// preference, not a shared resource, so adding DB plumbing would be premature for v1). The filter logic
// mirrors the server's `query_table` (see server/src/doc/document.ts) so widgets round-trip identically
// with what an agent would see; we duplicate the small helper here rather than build a shared package
// because the rule is tiny and matches the existing localStorage pattern in `useAgentChat.ts`.

import { useCallback, useEffect, useState } from "react";

/** Optional row filter — same shape as the server `query_table` tool's filter argument. */
export interface WidgetFilter {
  columnId: string;
  op: "equals" | "contains";
  value: string;
}

/** One widget pin on the Home view. */
export interface Widget {
  id: string;
  title: string;
  pageId: string;
  tableId: string;
  filter?: WidgetFilter;
}

/** Match the server's `equals` / `contains` semantics: case-insensitive substring vs case-insensitive
 *  exact. Kept here so the web filter applies identically to what `query_table` does on the server. */
export function applyWidgetFilter<
  T extends { cells: Record<string, string> },
>(rows: readonly T[], filter: WidgetFilter | undefined): T[] {
  if (!filter) return [...rows];
  const needle = filter.value.toLowerCase();
  return rows.filter((r) => {
    const cell = r.cells[filter.columnId] ?? "";
    const hay = cell.toLowerCase();
    return filter.op === "equals" ? hay === needle : hay.includes(needle);
  });
}

const STORAGE_KEY = "kortex.homeWidgets.v1";

function readWidgets(): Widget[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: Widget[] = [];
    for (const w of parsed) {
      if (!w || typeof w !== "object") continue;
      const ww = w as Partial<Widget> & { filter?: Partial<WidgetFilter> };
      if (
        typeof ww.id === "string" &&
        typeof ww.title === "string" &&
        typeof ww.pageId === "string" &&
        typeof ww.tableId === "string"
      ) {
        out.push({
          id: ww.id,
          title: ww.title,
          pageId: ww.pageId,
          tableId: ww.tableId,
          filter:
            ww.filter &&
            typeof ww.filter === "object" &&
            typeof ww.filter.columnId === "string" &&
            typeof ww.filter.value === "string" &&
            (ww.filter.op === "equals" || ww.filter.op === "contains")
              ? {
                  columnId: ww.filter.columnId,
                  op: ww.filter.op,
                  value: ww.filter.value,
                }
              : undefined,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeWidgets(widgets: Widget[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(widgets));
  } catch {
    /* localStorage can throw (private browsing, quota) — preferences are a nicety, not critical. */
  }
}

export interface UseWidgets {
  widgets: Widget[];
  addWidget: (w: Omit<Widget, "id">) => Widget;
  removeWidget: (id: string) => void;
}

export function useWidgets(): UseWidgets {
  // Seed from localStorage once; the effect below keeps subsequent edits in sync.
  const [widgets, setWidgets] = useState<Widget[]>(() => readWidgets());

  useEffect(() => {
    writeWidgets(widgets);
  }, [widgets]);

  const addWidget = useCallback((w: Omit<Widget, "id">): Widget => {
    const id = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const created: Widget = { ...w, id };
    setWidgets((prev) => [...prev, created]);
    return created;
  }, []);

  const removeWidget = useCallback((id: string) => {
    setWidgets((prev) => prev.filter((w) => w.id !== id));
  }, []);

  return { widgets, addWidget, removeWidget };
}