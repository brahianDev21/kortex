// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-turn usage/spend accounting (SPEC §6, §5.1). Written by the ModelGateway after each model turn;
// powers the spend dashboard.
import { prisma } from "./db.js";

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

/** Shape returned by `summarizeUsage` — powers the Phase 1.5 dashboard. */
export interface UsageSummary {
  totals: { tokensIn: number; tokensOut: number; costUsd: number; turns: number };
  byDay: UsageByDay[];
  byModel: UsageByModel[];
}

/**
 * Aggregates every row in `usageRecord` into totals, a per-day breakdown (UTC, ascending), and a
 * per-model breakdown (descending by spend). Aggregation happens in JS rather than SQL so SQLite's
 * lack of a portable `date(createdAt)` truncation never blocks us (SPEC §6).
 */
export async function summarizeUsage(): Promise<UsageSummary> {
  const records = await prisma.usageRecord.findMany();

  const totals = { tokensIn: 0, tokensOut: 0, costUsd: 0, turns: 0 };
  const dayMap = new Map<string, UsageByDay>();
  const modelMap = new Map<string, UsageByModel>();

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
  }

  const byDay = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  const byModel = Array.from(modelMap.values()).sort((a, b) => b.costUsd - a.costUsd);

  return { totals, byDay, byModel };
}
