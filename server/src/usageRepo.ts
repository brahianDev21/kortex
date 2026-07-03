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
