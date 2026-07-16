// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The `gymRoutine` custom block — a personal-config in-page view for workout routines. Rows live inside
// `Page.content` (no separate Prisma table — it's a single-user local seed, no cross-page queries
// needed), keyed by their `day` so a row of day-filter pills at the top of the chrome narrows the
// visible table in real time.
//
// Like `pageLink` and `taskDatabase`, this is a `content: "none"` interactive block: BlockNote
// instantiates it itself, so we use `createReactBlockSpec`'s `props` to ferry the rows through and
// sit everything inside `contentEditable={false}` so ProseMirror never tries to edit it.
//
// The styling copies the palette tokens, segmented-pill control, and table chrome used elsewhere in
// the app (TaskDatabaseBlock / WidgetsPanel) so the block reads as native chrome under every palette.

import { useMemo, useState } from "react";
import { createReactBlockSpec } from "@blocknote/react";

/** One row of the routine. All fields are free-form strings on purpose — users write things like
 *  `"3"` vs `"3 sets"`, `"5-8"` vs `"8 to 10"`, `"3 min"` vs `"180s"`. */
export interface GymRow {
  id: string;
  name: string;
  sets: string;
  reps: string;
  rest: string;
  notes: string;
  day: string;
}

const DAYS = ["Push 1", "Pull 1", "Legs 1", "Push 2", "Pull 2", "Legs 2"] as const;

/** Read a defensive `rows` prop out of a BlockNote block.props of unknown shape. */
function readRows(props: Record<string, unknown> | undefined): GymRow[] {
  const r = props?.rows;
  if (!Array.isArray(r)) return [];
  const out: GymRow[] = [];
  for (const row of r) {
    if (!row || typeof row !== "object") continue;
    const o = row as Partial<GymRow>;
    if (typeof o.id !== "string" || typeof o.name !== "string") continue;
    out.push({
      id: o.id,
      name: o.name,
      sets: typeof o.sets === "string" ? o.sets : "",
      reps: typeof o.reps === "string" ? o.reps : "",
      rest: typeof o.rest === "string" ? o.rest : "",
      notes: typeof o.notes === "string" ? o.notes : "",
      day: typeof o.day === "string" ? o.day : "",
    });
  }
  return out;
}

// --- Block spec -------------------------------------------------------------------------------

/**
 * Build the `gymRoutine` block spec. `createReactBlockSpec` returns a factory in @blocknote/react
 * 0.51, so the schema entry is `gymRoutine: createGymRoutineSpec()()`.
 *
 * No `propSchema`: the row payload is a structured `rows: GymRow[]` carried under `block.props`
 * (BlockNote passes the props through unchanged — propSchema is just for typed scalar props).
 */
export function createGymRoutineSpec() {
  return createReactBlockSpec(
    { type: "gymRoutine", content: "none", propSchema: {} },
    {
      render: (props) => <GymRoutineView rows={readRows(props.block.props as Record<string, unknown>)} />,
    }
  );
}

// --- View -------------------------------------------------------------------------------------

export function GymRoutineView({ rows }: { rows: GymRow[] }): JSX.Element {
  // Default to the first day that actually has rows, falling back to "All" for an empty block.
  const [filter, setFilter] = useState<string>(() => {
    if (rows.length === 0) return "all";
    for (const d of DAYS) if (rows.some((r) => r.day === d)) return d;
    return "all";
  });

  // Counts per day (for the pill badges).
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows.length };
    for (const d of DAYS) c[d] = 0;
    for (const r of rows) if (r.day in c) c[r.day] = (c[r.day] ?? 0) + 1;
    return c;
  }, [rows]);

  const visible = filter === "all" ? rows : rows.filter((r) => r.day === filter);

  return (
    <div
      contentEditable={false}
      // `.themed` so palette swaps (Onboarding preview) repaint without a remount jolt.
      className="my-2 rounded-lg border border-border bg-surface/60 themed"
      data-gym-routine
    >
      <Header filter={filter} onFilter={setFilter} counts={counts} totalCount={rows.length} />
      <div className="p-3">
        <Table rows={visible} filter={filter} />
      </div>
    </div>
  );
}

function Header({
  filter,
  onFilter,
  counts,
  totalCount,
}: {
  filter: string;
  onFilter: (v: string) => void;
  counts: Record<string, number>;
  totalCount: number;
}): JSX.Element {
  const pillClass = (active: boolean): string =>
    "rounded px-2.5 py-1 text-xs font-medium transition-colors " +
    (active ? "bg-accent text-accent-contrast" : "text-muted hover:bg-surface-2");

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
      <div className="flex items-center gap-2">
        <span aria-hidden className="text-faint select-none">🏋</span>
        <h2 className="font-display text-base font-semibold tracking-tight">Gym routine</h2>
        <span className="font-mono text-[0.7rem] uppercase tracking-widest text-faint">
          {totalCount} exercise{totalCount === 1 ? "" : "s"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Filter by day">
        <button
          type="button"
          role="tab"
          aria-selected={filter === "all"}
          onClick={() => onFilter("all")}
          className={pillClass(filter === "all")}
        >
          All <span className="ml-1 font-mono text-[0.65rem] opacity-70">{counts.all}</span>
        </button>
        {DAYS.map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={filter === d}
            onClick={() => onFilter(d)}
            className={pillClass(filter === d)}
            disabled={counts[d] === 0}
            title={counts[d] === 0 ? `${d} — no exercises yet` : d}
          >
            {d}
            {counts[d]! > 0 && (
              <span className="ml-1 font-mono text-[0.65rem] opacity-70">{counts[d]}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function Table({ rows, filter }: { rows: GymRow[]; filter: string }): JSX.Element {
  if (rows.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-faint">
        {filter === "all"
          ? "No exercises yet. Add rows to this block to populate the routine."
          : `No exercises yet for ${filter}.`}
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded border border-border">
      <table className="min-w-full text-left text-xs">
        <thead className="bg-surface-2">
          <tr className="text-faint">
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Ejercicio
            </th>
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Series
            </th>
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Reps
            </th>
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Descanso
            </th>
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Notas
            </th>
            <th className="border-b border-border px-3 py-2 font-mono text-[0.7rem] font-normal uppercase tracking-widest">
              Día
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, i) => (
            <tr key={r.id} className={i % 2 === 1 ? "bg-surface-2/40" : ""}>
              <td className="px-3 py-2 align-top text-text">{r.name}</td>
              <td className="px-3 py-2 align-top font-mono text-muted">{r.sets}</td>
              <td className="px-3 py-2 align-top font-mono text-muted">{r.reps}</td>
              <td className="px-3 py-2 align-top font-mono text-muted">{r.rest}</td>
              <td className="px-3 py-2 align-top text-muted">{r.notes || "—"}</td>
              <td className="px-3 py-2 align-top">
                <span className="inline-flex items-center rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[0.7rem] text-muted">
                  {r.day}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Public helper used by `web/src/lib/blocks.ts` to render the agent-visible plaintext summary. */
export function gymSummary(rows: GymRow[]): string {
  if (rows.length === 0) return "Gym routine · empty";
  const dayCounts = new Map<string, number>();
  for (const r of rows) dayCounts.set(r.day, (dayCounts.get(r.day) ?? 0) + 1);
  const days = [...dayCounts.entries()].map(([d, n]) => `${d} (${n})`).join(", ");
  return `Gym routine · ${rows.length} exercise${rows.length === 1 ? "" : "s"} · ${days}`;
}
