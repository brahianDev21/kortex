// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — AgentProfile persistence (Phase 2 Slice A).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import {
  createAgentProfile,
  deleteAgentProfile,
  getAgentProfile,
  listAgentProfiles,
  updateAgentProfile,
} from "./agentProfileRepo.js";

beforeEach(async () => {
  await prisma.agentProfile.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("agentProfileRepo", () => {
  it("creates a profile and reads allowedTools + skills back as arrays", async () => {
    const profile = await createAgentProfile({
      name: "Finance",
      systemPrompt: "Legacy prompt kept for back-compat.",
      allowedTools: ["read_block", "update_block"],
      model: "anthropic/claude-opus-4-8",
      role: "Finance tracker",
      rules: "Never invent numbers.",
      skills: ["budgeting", "csv-cleanup"],
      context: "Tracks household budget.",
      temperature: 0.2,
      isMaster: false,
    });
    expect(profile.allowedTools).toEqual(["read_block", "update_block"]);
    expect(profile.skills).toEqual(["budgeting", "csv-cleanup"]);
    expect(profile.role).toBe("Finance tracker");
    expect(profile.rules).toBe("Never invent numbers.");
    expect(profile.context).toBe("Tracks household budget.");
    expect(profile.temperature).toBe(0.2);
    expect(profile.isMaster).toBe(false);

    const fetched = await getAgentProfile(profile.id);
    expect(fetched?.allowedTools).toEqual(["read_block", "update_block"]);
    expect(fetched?.skills).toEqual(["budgeting", "csv-cleanup"]);
    expect(fetched?.name).toBe("Finance");
  });

  it("defaults allowedTools and skills to empty arrays when omitted", async () => {
    const profile = await createAgentProfile({ name: "Bare" });
    expect(profile.allowedTools).toEqual([]);
    expect(profile.skills).toEqual([]);
    expect(profile.temperature).toBeNull();
    expect(profile.isMaster).toBe(false);
  });

  it("lists profiles in creation order", async () => {
    const a = await createAgentProfile({ name: "A" });
    const b = await createAgentProfile({ name: "B" });
    expect((await listAgentProfiles()).map((p) => p.id)).toEqual([a.id, b.id]);
  });

  it("returns null for a missing profile", async () => {
    expect(await getAgentProfile("nope")).toBeNull();
  });

  it("updates only the fields included in the patch and re-encodes arrays", async () => {
    const created = await createAgentProfile({
      name: "Old",
      allowedTools: ["read_block"],
      skills: ["old-skill"],
    });

    const updated = await updateAgentProfile(created.id, {
      name: "New",
      allowedTools: ["read_block", "update_block"],
      skills: ["new-skill", "another"],
      temperature: 0.5,
    });
    expect(updated?.name).toBe("New");
    expect(updated?.allowedTools).toEqual(["read_block", "update_block"]);
    expect(updated?.skills).toEqual(["new-skill", "another"]);
    expect(updated?.temperature).toBe(0.5);
    // Untouched fields stay intact.
    expect(updated?.systemPrompt).toBeNull();

    // Re-read from disk to prove the JSON encoding round-trips.
    const reread = await getAgentProfile(created.id);
    expect(reread?.allowedTools).toEqual(["read_block", "update_block"]);
    expect(reread?.skills).toEqual(["new-skill", "another"]);
  });

  it("updateAgentProfile returns null when the id does not exist", async () => {
    const result = await updateAgentProfile("nope", { name: "X" });
    expect(result).toBeNull();
  });

  it("deletes a profile and returns the number of rows removed", async () => {
    const a = await createAgentProfile({ name: "Delete me" });
    expect(await deleteAgentProfile(a.id)).toBe(1);
    expect(await getAgentProfile(a.id)).toBeNull();
  });

  it("deleteAgentProfile returns 0 when the id does not exist", async () => {
    expect(await deleteAgentProfile("nope")).toBe(0);
  });

  it("deleteAgentProfile can remove an isMaster profile at the repo layer (route enforces the guard)", async () => {
    const master = await createAgentProfile({ name: "Master", isMaster: true });
    // The repo doesn't know about the master sentinel rule — that lives in the route (DELETE /agents/:id
    // returns 409). The repo's job is just to delete the row.
    expect(await deleteAgentProfile(master.id)).toBe(1);
    expect(await getAgentProfile(master.id)).toBeNull();
  });
});