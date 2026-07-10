// SPDX-License-Identifier: AGPL-3.0-or-later
// Phase 1.5 dashboard (SPEC §8): the connected model, lifetime totals, a daily spend chart, and a
// per-model breakdown. Charts are hand-rolled inline SVG (no chart library — licensing review would
// block a new dep). All numbers come from `GET /usage`; the model control writes back via
// `PATCH /workspace`.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  api,
  ApiError,
  type UsageByAgent,
  type UsageByDay,
  type UsageByModel,
  type UsageRange,
} from "../lib/api";
import { useSetDefaultModel, useSetFallbackModel, useSetModelKey, useUsage } from "../lib/queries";
import { Button, Spinner, Tag, TextInput } from "../ui";

export function Dashboard({ onOpenAgents }: { onOpenAgents?: () => void } = {}): JSX.Element {
  const statusQ = useQuery({ queryKey: ["status"], queryFn: api.status });
  const [range, setRange] = useState<UsageRange>("all");
  const usageQ = useUsage(range);
  const setModel = useSetDefaultModel();
  const setFallback = useSetFallbackModel();

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-2 text-sm text-muted">Your model, your spend, your turn count.</p>
        </div>
        <RangeControl range={range} onChange={setRange} />
      </div>

      {onOpenAgents && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-sm">
          <p className="text-muted">
            Each page can have its own agent — role, rules, skills, and the tools it’s allowed to call.
          </p>
          <button
            type="button"
            onClick={onOpenAgents}
            className="rounded border border-border px-2.5 py-1 text-xs text-text hover:bg-surface-2"
          >
            Manage agents →
          </button>
        </div>
      )}

      <section className="mt-6 space-y-3">
        <ModelControl
          model={statusQ.data?.defaultModel ?? null}
          hasKey={statusQ.data?.hasModelKey ?? false}
          busy={setModel.isPending}
          error={setModel.isError ? (setModel.error as ApiError).message : null}
          onSave={(m) => setModel.mutate(m)}
        />
        <FallbackModelControl
          fallbackModel={statusQ.data?.fallbackModel ?? null}
          busy={setFallback.isPending}
          error={setFallback.isError ? (setFallback.error as ApiError).message : null}
          onSave={(m) => setFallback.mutate(m)}
          onClear={() => setFallback.mutate(null)}
        />
        <KeyControl hasKey={statusQ.data?.hasModelKey ?? false} />
      </section>

      <section className="mt-8">
        <h2 className="font-mono text-xs uppercase tracking-widest text-faint">Totals</h2>
        <div className="mt-3">
          {usageQ.isLoading ? (
            <Spinner label="Loading usage…" />
          ) : usageQ.data ? (
            <TotalsCards totals={usageQ.data.totals} />
          ) : (
            <p className="text-sm text-faint">No usage recorded yet.</p>
          )}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="font-mono text-xs uppercase tracking-widest text-faint">Spend over time</h2>
        <div className="mt-3">
          {usageQ.isLoading ? (
            <Spinner label="Loading…" />
          ) : !usageQ.data || usageQ.data.byDay.length === 0 ? (
            <EmptyChart />
          ) : (
            <SpendChart byDay={usageQ.data.byDay} />
          )}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="font-mono text-xs uppercase tracking-widest text-faint">By model</h2>
        <div className="mt-3">
          {usageQ.isLoading ? (
            <Spinner label="Loading…" />
          ) : !usageQ.data || usageQ.data.byModel.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-faint">
              No model usage yet.
            </p>
          ) : (
            <ModelBreakdown rows={usageQ.data.byModel} maxCost={Math.max(0, ...usageQ.data.byModel.map((r) => r.costUsd))} />
          )}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="font-mono text-xs uppercase tracking-widest text-faint">By agent</h2>
        <div className="mt-3">
          {usageQ.isLoading ? (
            <Spinner label="Loading…" />
          ) : !usageQ.data || usageQ.data.byAgent.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-faint">
              No agent usage yet.
            </p>
          ) : (
            <AgentBreakdown rows={usageQ.data.byAgent} maxCost={Math.max(0, ...usageQ.data.byAgent.map((r) => r.costUsd))} />
          )}
        </div>
      </section>
    </div>
  );
}

// --- Range control --------------------------------------------------------

const RANGE_OPTIONS: { value: UsageRange; label: string }[] = [
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
];

function RangeControl({
  range,
  onChange,
}: {
  range: UsageRange;
  onChange: (r: UsageRange) => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Usage date range"
      className="inline-flex rounded-lg border border-border p-0.5"
    >
      {RANGE_OPTIONS.map((o) => {
        const active = o.value === range;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={
              active
                ? "rounded px-2.5 py-1 text-xs bg-surface-2 text-text"
                : "rounded px-2.5 py-1 text-xs text-muted hover:text-text"
            }
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// --- Model control --------------------------------------------------------

function ModelControl({
  model,
  hasKey,
  busy,
  error,
  onSave,
}: {
  model: string | null;
  hasKey: boolean;
  busy: boolean;
  error: string | null;
  onSave: (model: string) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? model ?? "";
  const dirty = draft != null && draft !== model;

  return (
    <div className="themed rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs uppercase tracking-widest text-faint">Default model</span>
        {hasKey ? (
          <Tag>key connected</Tag>
        ) : (
          <Tag>no key</Tag>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <TextInput
          mono
          spellCheck={false}
          value={value}
          placeholder="provider/model"
          onChange={(e) => setDraft(e.target.value)}
          className="max-w-sm flex-1"
        />
        <Button
          onClick={() => {
            const trimmed = value.trim();
            if (!trimmed) return;
            onSave(trimmed);
            setDraft(null);
          }}
          disabled={!dirty || busy || !value.trim()}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
        {dirty && (
          <button
            type="button"
            onClick={() => setDraft(null)}
            className="text-xs text-faint hover:text-muted"
          >
            Cancel
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-faint">
        The master agent uses this unless a page sets its own. OpenRouter ids, e.g.{" "}
        <span className="font-mono">anthropic/claude-sonnet-5</span>.
      </p>
      {error && (
        <p className="mt-2 text-xs text-accent" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// --- Key control ----------------------------------------------------------

function KeyControl({ hasKey }: { hasKey: boolean }): JSX.Element {
  const setKey = useSetModelKey();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim();
  const canSave = !setKey.isPending && trimmed.length > 0;

  return (
    <div className="themed rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs uppercase tracking-widest text-faint">OpenRouter key</span>
        {hasKey ? <Tag>key connected</Tag> : <Tag>no key</Tag>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <TextInput
          type="password"
          mono
          spellCheck={false}
          autoComplete="off"
          value={draft}
          placeholder="sk-or-…"
          onChange={(e) => setDraft(e.target.value)}
          className="max-w-sm flex-1"
        />
        <Button
          onClick={() =>
            setKey.mutate(trimmed, {
              onSuccess: () => setDraft(""),
            })
          }
          disabled={!canSave}
        >
          {setKey.isPending ? "Saving…" : "Save"}
        </Button>
        {draft.length > 0 && (
          <button
            type="button"
            onClick={() => setDraft("")}
            className="text-xs text-faint hover:text-muted"
          >
            Cancel
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-faint">
        Paste a new key to rotate the existing one. Stored encrypted with AES-256-GCM and never echoed.
      </p>
      {setKey.isError && (
        <p className="mt-2 text-xs text-accent" role="alert">
          {(setKey.error as ApiError).message}
        </p>
      )}
    </div>
  );
}

// --- Fallback model control ----------------------------------------------

function FallbackModelControl({
  fallbackModel,
  busy,
  error,
  onSave,
  onClear,
}: {
  fallbackModel: string | null;
  busy: boolean;
  error: string | null;
  onSave: (model: string) => void;
  onClear: () => void;
}): JSX.Element {
  // nullable model id with a Clear button — same shape as ModelControl, but the field can be EMPTY
  // (which means "no fallback configured"). The mutation distinguishes set (string) from clear (null)
  // via the `api.setFallbackModel` signature.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? fallbackModel ?? "";
  const dirty = draft != null && draft !== fallbackModel;
  const isEmpty = (fallbackModel ?? "") === "";

  return (
    <div className="themed rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs uppercase tracking-widest text-faint">Fallback model</span>
        {isEmpty ? (
          <Tag>none</Tag>
        ) : (
          <Tag>backup ready</Tag>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <TextInput
          mono
          spellCheck={false}
          value={value}
          placeholder="provider/model"
          onChange={(e) => setDraft(e.target.value)}
          className="max-w-sm flex-1"
        />
        <Button
          onClick={() => {
            const trimmed = value.trim();
            if (!trimmed) return;
            onSave(trimmed);
            setDraft(null);
          }}
          disabled={!dirty || busy || !value.trim()}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
        {dirty ? (
          <button
            type="button"
            onClick={() => setDraft(null)}
            className="text-xs text-faint hover:text-muted"
          >
            Cancel
          </button>
        ) : (
          !isEmpty && (
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                onClear();
              }}
              className="text-xs text-faint hover:text-muted"
            >
              Clear
            </button>
          )
        )}
      </div>
      <p className="mt-2 text-xs text-faint">
        Used automatically if the primary errors retryably (network stall, 408/429/404, 5xx). Bad
        keys and credit failures fall straight through to the surface — only outages swap.
      </p>
      {error && (
        <p className="mt-2 text-xs text-accent" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// --- Totals cards ---------------------------------------------------------

function TotalsCards({
  totals,
}: {
  totals: { tokensIn: number; tokensOut: number; costUsd: number; turns: number };
}): JSX.Element {
  const cards = [
    { label: "Spend", value: formatUsd(totals.costUsd) },
    { label: "Tokens in", value: formatInt(totals.tokensIn) },
    { label: "Tokens out", value: formatInt(totals.tokensOut) },
    { label: "Turns", value: formatInt(totals.turns) },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {cards.map((c) => (
        <div key={c.label} className="themed rounded-lg border border-border bg-surface p-4">
          <p className="font-mono text-[0.7rem] uppercase tracking-widest text-faint">{c.label}</p>
          <p className="mt-2 font-display text-xl font-semibold tabular-nums tracking-tight text-text">
            {c.value}
          </p>
        </div>
      ))}
    </div>
  );
}

// --- Spend chart (inline SVG) ---------------------------------------------

const CHART_W = 640;
const CHART_H = 180;
const CHART_PAD = { top: 16, right: 16, bottom: 28, left: 44 };

function SpendChart({ byDay }: { byDay: UsageByDay[] }): JSX.Element {
  const maxCost = Math.max(0.000001, ...byDay.map((d) => d.costUsd));
  const innerW = CHART_W - CHART_PAD.left - CHART_PAD.right;
  const innerH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
  const barWidth = byDay.length > 0 ? innerW / byDay.length : 0;
  const barInnerW = Math.max(0, barWidth - 6);

  // Pick a sparse set of y-axis ticks (1, 2, 4, or 5 segments depending on magnitude).
  const ticks = niceTicks(0, maxCost, 4);

  return (
    <div className="themed rounded-lg border border-border bg-surface p-4">
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="w-full" role="img" aria-label="Daily spend">
        {/* Y axis grid + labels */}
        {ticks.map((t) => {
          const y = CHART_PAD.top + innerH - (t / maxCost) * innerH;
          return (
            <g key={t}>
              <line
                x1={CHART_PAD.left}
                x2={CHART_W - CHART_PAD.right}
                y1={y}
                y2={y}
                stroke="var(--color-border)"
                strokeDasharray="2 4"
              />
              <text
                x={CHART_PAD.left - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--color-faint)"
                fontFamily="var(--font-mono)"
              >
                {formatUsd(t)}
              </text>
            </g>
          );
        })}

        {/* Bars */}
        {byDay.map((d, i) => {
          const h = (d.costUsd / maxCost) * innerH;
          const x = CHART_PAD.left + i * barWidth + (barWidth - barInnerW) / 2;
          const y = CHART_PAD.top + innerH - h;
          return (
            <g key={d.date}>
              <rect x={x} y={y} width={barInnerW} height={h} rx="2" fill="var(--color-accent)" opacity="0.85">
                <title>{`${d.date} · ${formatUsd(d.costUsd)}`}</title>
              </rect>
            </g>
          );
        })}

        {/* X axis labels — show the first, last, and roughly evenly-spaced points. */}
        {xLabelPositions(byDay).map((idx) => {
          const d = byDay[idx]!;
          const x = CHART_PAD.left + idx * barWidth + barWidth / 2;
          return (
            <text
              key={d.date}
              x={x}
              y={CHART_H - 8}
              textAnchor="middle"
              fontSize="10"
              fill="var(--color-faint)"
              fontFamily="var(--font-mono)"
            >
              {shortDate(d.date)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

function EmptyChart(): JSX.Element {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-faint">
      Nothing to plot yet — start a chat and the daily spend will show up here.
    </div>
  );
}

// --- Per-model breakdown --------------------------------------------------

function ModelBreakdown({ rows, maxCost }: { rows: UsageByModel[]; maxCost: number }): JSX.Element {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {rows.map((r) => {
        const pct = maxCost > 0 ? (r.costUsd / maxCost) * 100 : 0;
        return (
          <li key={r.model} className="px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate font-mono text-sm text-text">{r.model}</span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted">
                {formatUsd(r.costUsd)} · {r.turns} turn{r.turns === 1 ? "" : "s"}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-1.5 font-mono text-[0.7rem] text-faint">
              in {formatInt(r.tokensIn)} · out {formatInt(r.tokensOut)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// --- Per-agent breakdown --------------------------------------------------

function AgentBreakdown({ rows, maxCost }: { rows: UsageByAgent[]; maxCost: number }): JSX.Element {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {rows.map((r) => {
        const pct = maxCost > 0 ? (r.costUsd / maxCost) * 100 : 0;
        return (
          <li key={r.agentProfileId} className="px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate font-mono text-sm text-text">{r.label}</span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted">
                {formatUsd(r.costUsd)} · {r.turns} turn{r.turns === 1 ? "" : "s"}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-1.5 font-mono text-[0.7rem] text-faint">
              in {formatInt(r.tokensIn)} · out {formatInt(r.tokensOut)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// --- formatting + chart helpers ------------------------------------------

function formatInt(n: number): string {
  return n.toLocaleString();
}

function formatUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function shortDate(iso: string): string {
  // YYYY-MM-DD → M/D for the axis label.
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

/** Round to ~N "nice" ticks between min and max. */
function niceTicks(min: number, max: number, target: number): number[] {
  if (max <= min) return [min];
  const range = max - min;
  const rawStep = range / target;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / magnitude;
  let step: number;
  if (norm < 1.5) step = 1 * magnitude;
  else if (norm < 3) step = 2 * magnitude;
  else if (norm < 7) step = 5 * magnitude;
  else step = 10 * magnitude;
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

/** Indexes along `byDay` to label — first, last, and an even spread in between. */
function xLabelPositions(byDay: UsageByDay[]): number[] {
  if (byDay.length === 0) return [];
  if (byDay.length <= 5) return byDay.map((_, i) => i);
  const set = new Set<number>([0, byDay.length - 1]);
  const step = (byDay.length - 1) / 4;
  for (let i = 1; i < 4; i++) set.add(Math.round(i * step));
  return Array.from(set).sort((a, b) => a - b);
}
