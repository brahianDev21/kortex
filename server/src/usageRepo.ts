// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-turn usage/spend accounting (SPEC §6, §5.1). Written by the ModelGateway after each model turn;
// powers the spend dashboard.
import { prisma } from "./db.js";
import { MASTER_AGENT_ID } from "./agent/agentConfig.js";

export interface UsageInput {
  model: string;
  agentProfileId?: string | null;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export async function recordUsage(usage: UsageInput): Promise<void> {
  await prisma.usageRecord.create({
    data: {
      model: usage.model,
      agentProfileId: usage.agentProfileId ?? null,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
      costUsd: usage.costUsd,
    },
  });
}

/** A day's aggregated token/cost totals, ordered ascending by date. */
export interface UsageByDay {
  date: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

/** One row per model, ordered descending by `costUsd`. */
export interface UsageByModel {
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  turns: number;
}

/** One row per agent profile (or the `master` sentinel / `unknown`), ordered descending by `costUsd`. */
export interface UsageByAgent {
  agentProfileId: string;
  label: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  turns: number;
}

/** Shape returned by `summarizeUsage` — powers the Phase 1.5 dashboard. */
export interface UsageSummary {
  totals: { tokensIn: number; tokensOut: number; costUsd: number; turns: number };
  byDay: UsageByDay[];
  byModel: UsageByModel[];
  byAgent: UsageByAgent[];
}

/**
 * Aggregates every row in `usageRecord` into totals, a per-day breakdown (UTC, ascending), a
 * per-model breakdown (descending by spend), and a per-agent breakdown (descending by spend).
 * Aggregation happens in JS rather than SQL so SQLite's lack of a portable `date(createdAt)`
 * truncation never blocks us (SPEC §6). An optional `since` cutoff restricts the window to rows
 * created on/after that date — the dashboard uses it for "7d" / "30d" filters.
 */
export async function summarizeUsage(opts?: { since?: Date }): Promise<UsageSummary> {
  const records = await prisma.usageRecord.findMany(
    opts?.since ? { where: { createdAt: { gte: opts.since } } } : undefined
  );

  const totals = { tokensIn: 0, tokensOut: 0, costUsd: 0, turns: 0 };
  const dayMap = new Map<string, UsageByDay>();
  const modelMap = new Map<string, UsageByModel>();
  const agentMap = new Map<string, UsageByAgent>();

  for (const r of records) {
    totals.tokensIn += r.tokensIn;
    totals.tokensOut += r.tokensOut;
    totals.costUsd += r.costUsd;
    totals.turns += 1;

    const date = r.createdAt.toISOString().slice(0, 10);
    const day = dayMap.get(date) ?? { date, tokensIn: 0, tokensOut: 0, costUsd: 0 };
    day.tokensIn += r.tokensIn;
    day.tokensOut += r.tokensOut;
    day.costUsd += r.costUsd;
    dayMap.set(date, day);

    const model = modelMap.get(r.model) ?? {
      model: r.model,
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      turns: 0,
    };
    model.tokensIn += r.tokensIn;
    model.tokensOut += r.tokensOut;
    model.costUsd += r.costUsd;
    model.turns += 1;
    modelMap.set(r.model, model);

    const agentKey = r.agentProfileId ?? "unknown";
    const agent = agentMap.get(agentKey) ?? {
      agentProfileId: agentKey,
      label: agentKey,
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      turns: 0,
    };
    agent.tokensIn += r.tokensIn;
    agent.tokensOut += r.tokensOut;
    agent.costUsd += r.costUsd;
    agent.turns += 1;
    agentMap.set(agentKey, agent);
  }

  // Resolve labels for page AgentProfile ids in one query (avoids N+1).
  const resolvedIds = Array.from(agentMap.keys()).filter(
    (id) => id !== MASTER_AGENT_ID && id !== "unknown"
  );
  const profiles =
    resolvedIds.length > 0
      ? await prisma.agentProfile.findMany({ where: { id: { in: resolvedIds } } })
      : [];
  const nameById = new Map(profiles.map((p) => [p.id, p.name]));

  for (const row of agentMap.values()) {
    if (row.agentProfileId === MASTER_AGENT_ID) row.label = "master agent";
    else if (row.agentProfileId === "unknown" || !nameById.has(row.agentProfileId))
      row.label = "unknown";
    else row.label = nameById.get(row.agentProfileId)!;
  }

  const byDay = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  const byModel = Array.from(modelMap.values()).sort((a, b) => b.costUsd - a.costUsd);
  const byAgent = Array.from(agentMap.values()).sort((a, b) => b.costUsd - a.costUsd);

  return { totals, byDay, byModel, byAgent };
}