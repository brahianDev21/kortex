// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — AgentProfile persistence.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import {
  createAgentProfile,
  getAgentProfile,
  listAgentProfiles,
} from "./agentProfileRepo.js";

beforeEach(async () => {
  await prisma.agentProfile.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("agentProfileRepo", () => {
  it("creates a profile and reads allowedTools back as an array", async () => {
    const profile = await createAgentProfile({
      name: "Finance",
      systemPrompt: "You manage the Finance page.",
      allowedTools: ["read_block", "update_block"],
      model: "anthropic/claude-opus-4-8",
    });
    expect(profile.allowedTools).toEqual(["read_block", "update_block"]);

    const fetched = await getAgentProfile(profile.id);
    expect(fetched?.allowedTools).toEqual(["read_block", "update_block"]);
    expect(fetched?.name).toBe("Finance");
  });

  it("defaults allowedTools to an empty array", async () => {
    const profile = await createAgentProfile({ name: "Bare" });
    expect(profile.allowedTools).toEqual([]);
  });

  it("lists profiles in creation order", async () => {
    const a = await createAgentProfile({ name: "A" });
    const b = await createAgentProfile({ name: "B" });
    expect((await listAgentProfiles()).map((p) => p.id)).toEqual([a.id, b.id]);
  });

  it("returns null for a missing profile", async () => {
    expect(await getAgentProfile("nope")).toBeNull();
  });
});
