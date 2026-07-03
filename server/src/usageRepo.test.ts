// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — usage/spend accounting rows (SPEC §6).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { recordUsage } from "./usageRepo.js";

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
