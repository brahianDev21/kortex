// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — usage/spend accounting rows (SPEC §6).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { recordUsage, summarizeUsage } from "./usageRepo.js";
import { createAgentProfile } from "./agentProfileRepo.js";
import { MASTER_AGENT_ID } from "./agent/agentConfig.js";

beforeEach(async () => {
  await prisma.usageRecord.deleteMany();
  await prisma.agentProfile.deleteMany();
});
afterAll(async () => {
  await prisma.agentProfile.deleteMany();
  await prisma.$disconnect();
});

describe("recordUsage (SPEC §6)", () => {
  it("writes a usage record with model, agent, tokens and cost", async () => {
    await recordUsage({
      model: "openai/gpt-4o",
      agentProfileId: "agent_1",
      tokensIn: 120,
      tokensOut: 45,
      costUsd: 0.0031,
    });
    const row = await prisma.usageRecord.findFirst();
    expect(row).toMatchObject({
      model: "openai/gpt-4o",
      agentProfileId: "agent_1",
      tokensIn: 120,
      tokensOut: 45,
      costUsd: 0.0031,
    });
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("allows a null agentProfileId (master/global turns)", async () => {
    await recordUsage({ model: "anthropic/claude-3", tokensIn: 10, tokensOut: 5, costUsd: 0 });
    const row = await prisma.usageRecord.findFirst();
    expect(row?.agentProfileId).toBeNull();
  });
});

describe("summarizeUsage (SPEC §6)", () => {
  it("returns zeros across all buckets when no rows exist", async () => {
    const summary = await summarizeUsage();
    expect(summary.totals).toEqual({ tokensIn: 0, tokensOut: 0, costUsd: 0, turns: 0 });
    expect(summary.byDay).toEqual([]);
    expect(summary.byModel).toEqual([]);
    expect(summary.byAgent).toEqual([]);
  });

  it("aggregates totals, byDay (ascending) and byModel (descending by cost) across days and models", async () => {
    // 2026-07-06 — openai/gpt-4o (cheap), anthropic/claude-opus (expensive)
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        tokensIn: 100,
        tokensOut: 50,
        costUsd: 0.10,
        createdAt: new Date("2026-07-06T08:00:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        tokensIn: 200,
        tokensOut: 80,
        costUsd: 0.20,
        createdAt: new Date("2026-07-06T22:00:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "anthropic/claude-opus-4-8",
        tokensIn: 400,
        tokensOut: 300,
        costUsd: 5.00,
        createdAt: new Date("2026-07-06T12:00:00Z"),
      },
    });

    // 2026-07-07 — anthropic only
    await prisma.usageRecord.create({
      data: {
        model: "anthropic/claude-opus-4-8",
        tokensIn: 150,
        tokensOut: 75,
        costUsd: 1.50,
        createdAt: new Date("2026-07-07T03:30:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        tokensIn: 50,
        tokensOut: 25,
        costUsd: 0.05,
        createdAt: new Date("2026-07-07T23:59:00Z"),
      },
    });

    const summary = await summarizeUsage();

    // Totals across every row.
    expect(summary.totals).toMatchObject({
      tokensIn: 900,
      tokensOut: 530,
      turns: 5,
    });
    expect(summary.totals.costUsd).toBeCloseTo(6.85, 5);

    // byDay ascending: 2026-07-06 then 2026-07-07.
    expect(summary.byDay).toHaveLength(2);
    expect(summary.byDay[0]).toMatchObject({
      date: "2026-07-06",
      tokensIn: 700,
      tokensOut: 430,
    });
    expect(summary.byDay[0]!.costUsd).toBeCloseTo(5.30, 5);
    expect(summary.byDay[1]).toMatchObject({
      date: "2026-07-07",
      tokensIn: 200,
      tokensOut: 100,
    });
    expect(summary.byDay[1]!.costUsd).toBeCloseTo(1.55, 5);

    // byModel descending by cost: opus (6.50) before gpt-4o (0.35).
    expect(summary.byModel).toHaveLength(2);
    expect(summary.byModel[0]).toMatchObject({
      model: "anthropic/claude-opus-4-8",
      tokensIn: 550,
      tokensOut: 375,
      turns: 2,
    });
    expect(summary.byModel[0]!.costUsd).toBeCloseTo(6.50, 5);
    expect(summary.byModel[1]).toMatchObject({
      model: "openai/gpt-4o",
      tokensIn: 350,
      tokensOut: 155,
      turns: 3,
    });
    expect(summary.byModel[1]!.costUsd).toBeCloseTo(0.35, 5);
  });

  it("excludes rows older than the `since` cutoff from totals, byDay, byModel, and byAgent", async () => {
    // Two rows well before the cutoff — must be ignored.
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        agentProfileId: null,
        tokensIn: 1000,
        tokensOut: 500,
        costUsd: 5.0,
        createdAt: new Date("2026-06-01T12:00:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        agentProfileId: null,
        tokensIn: 2000,
        tokensOut: 1000,
        costUsd: 10.0,
        createdAt: new Date("2026-05-15T12:00:00Z"),
      },
    });

    // Three rows in the window — must all be included.
    await prisma.usageRecord.create({
      data: {
        model: "anthropic/claude-opus-4-8",
        agentProfileId: MASTER_AGENT_ID,
        tokensIn: 100,
        tokensOut: 50,
        costUsd: 1.0,
        createdAt: new Date("2026-07-05T08:00:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "anthropic/claude-opus-4-8",
        agentProfileId: MASTER_AGENT_ID,
        tokensIn: 200,
        tokensOut: 80,
        costUsd: 2.0,
        createdAt: new Date("2026-07-06T08:00:00Z"),
      },
    });
    await prisma.usageRecord.create({
      data: {
        model: "openai/gpt-4o",
        agentProfileId: "agent_x",
        tokensIn: 50,
        tokensOut: 25,
        costUsd: 0.5,
        createdAt: new Date("2026-07-07T08:00:00Z"),
      },
    });

    const since = new Date("2026-07-01T00:00:00Z");
    const summary = await summarizeUsage({ since });

    // Totals reflect the three in-window rows only (the two pre-window rows are excluded).
    expect(summary.totals.turns).toBe(3);
    expect(summary.totals.tokensIn).toBe(350);
    expect(summary.totals.tokensOut).toBe(155);
    expect(summary.totals.costUsd).toBeCloseTo(3.5, 5);

    // byDay contains only the in-window days.
    expect(summary.byDay).toHaveLength(3);
    expect(summary.byDay.map((d) => d.date)).toEqual([
      "2026-07-05",
      "2026-07-06",
      "2026-07-07",
    ]);

    // byModel: opus (3.0) before gpt-4o (0.5). The pre-window gpt-4o spend is gone.
    expect(summary.byModel).toHaveLength(2);
    expect(summary.byModel[0]).toMatchObject({ model: "anthropic/claude-opus-4-8", turns: 2 });
    expect(summary.byModel[0]!.costUsd).toBeCloseTo(3.0, 5);
    expect(summary.byModel[1]).toMatchObject({ model: "openai/gpt-4o", turns: 1 });
    expect(summary.byModel[1]!.costUsd).toBeCloseTo(0.5, 5);

    // byAgent: master agent (2 rows) and the null-profile row (id "agent_x" → label "unknown"
    // because no AgentProfile row exists for that id).
    expect(summary.byAgent).toHaveLength(2);
    expect(summary.byAgent[0]).toMatchObject({
      agentProfileId: MASTER_AGENT_ID,
      label: "master agent",
      turns: 2,
    });
    expect(summary.byAgent[0]!.costUsd).toBeCloseTo(3.0, 5);
    expect(summary.byAgent[1]).toMatchObject({
      agentProfileId: "agent_x",
      label: "unknown",
      turns: 1,
    });
  });

  it("aggregates byAgent with master / profile / unknown labels, descending by cost", async () => {
    const finance = await createAgentProfile({ name: "Finance" });

    // Master agent (most expensive) — two turns on opus.
    await recordUsage({
      model: "anthropic/claude-opus-4-8",
      agentProfileId: MASTER_AGENT_ID,
      tokensIn: 400,
      tokensOut: 300,
      costUsd: 5.0,
    });
    await recordUsage({
      model: "anthropic/claude-opus-4-8",
      agentProfileId: MASTER_AGENT_ID,
      tokensIn: 150,
      tokensOut: 75,
      costUsd: 1.5,
    });

    // Finance page agent — one turn on gpt-4o.
    await recordUsage({
      model: "openai/gpt-4o",
      agentProfileId: finance.id,
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.1,
    });

    // Unknown (null agentProfileId) — one cheap turn.
    await recordUsage({
      model: "openai/gpt-4o",
      tokensIn: 10,
      tokensOut: 5,
      costUsd: 0.001,
    });

    const summary = await summarizeUsage();

    expect(summary.byAgent).toHaveLength(3);

    // master agent — 6.50 total, 2 turns.
    expect(summary.byAgent[0]).toMatchObject({
      agentProfileId: MASTER_AGENT_ID,
      label: "master agent",
      tokensIn: 550,
      tokensOut: 375,
      turns: 2,
    });
    expect(summary.byAgent[0]!.costUsd).toBeCloseTo(6.5, 5);

    // Finance agent — 0.10 total, 1 turn, label resolved from AgentProfile row.
    expect(summary.byAgent[1]).toMatchObject({
      agentProfileId: finance.id,
      label: "Finance",
      tokensIn: 100,
      tokensOut: 50,
      turns: 1,
    });
    expect(summary.byAgent[1]!.costUsd).toBeCloseTo(0.1, 5);

    // Unknown — null agentProfileId aggregates under the "unknown" key/label.
    expect(summary.byAgent[2]).toMatchObject({
      agentProfileId: "unknown",
      label: "unknown",
      tokensIn: 10,
      tokensOut: 5,
      turns: 1,
    });
    expect(summary.byAgent[2]!.costUsd).toBeCloseTo(0.001, 5);
  });
});
