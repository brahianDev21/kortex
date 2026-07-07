// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — usage/spend accounting rows (SPEC §6).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { recordUsage, summarizeUsage } from "./usageRepo.js";

beforeEach(async () => {
  await prisma.usageRecord.deleteMany();
});
afterAll(async () => {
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
});
