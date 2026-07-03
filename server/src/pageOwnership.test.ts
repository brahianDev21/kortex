// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — subpage ownership rule (features/page-tree.feature scenarios 3–5, SPEC §7).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { createPage, getPage } from "./pageRepo.js";
import { createAgentProfile, listAgentProfiles } from "./agentProfileRepo.js";
import { createSubpage, resolveOwnership } from "./pageOwnership.js";

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
  await prisma.agentProfile.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** A "Finance" page owned by a "Finance" agent — the feature's Background. */
async function financeOwnedByFinanceAgent() {
  const agent = await createAgentProfile({ name: "Finance", allowedTools: ["read_block"] });
  const finance = await createPage({ title: "Finance", agentProfileId: agent.id });
  return { agent, finance };
}

describe("subpage ownership (SPEC §7)", () => {
  it("raises the ownership question when the parent has an owning agent", async () => {
    const { agent, finance } = await financeOwnedByFinanceAgent();
    const { page, ownershipQuestion } = await createSubpage({
      title: "Invoices",
      parentId: finance.id,
    });
    expect(page.parentId).toBe(finance.id);
    expect(ownershipQuestion).toEqual({ parentAgentProfileId: agent.id });
  });

  it("does not raise a question under a parent with no owning agent", async () => {
    const parent = await createPage({ title: "Unowned" });
    const { ownershipQuestion } = await createSubpage({ title: "Child", parentId: parent.id });
    expect(ownershipQuestion).toBeNull();
  });

  it("keeps parent ownership: assigns parent's agent, spawns no new profile", async () => {
    const { agent, finance } = await financeOwnedByFinanceAgent();
    const { page } = await createSubpage({ title: "Invoices", parentId: finance.id });

    const { page: resolved, createdProfileId } = await resolveOwnership(page.id, "parent");
    expect(resolved.agentProfileId).toBe(agent.id);
    expect(createdProfileId).toBeNull();
    // Only the original Finance agent exists.
    expect((await listAgentProfiles()).map((p) => p.id)).toEqual([agent.id]);
  });

  it("spawns a new profile for the subpage when chosen", async () => {
    const { agent, finance } = await financeOwnedByFinanceAgent();
    const { page } = await createSubpage({ title: "Invoices", parentId: finance.id });

    const { page: resolved, createdProfileId } = await resolveOwnership(page.id, "new");
    expect(createdProfileId).not.toBeNull();
    expect(resolved.agentProfileId).toBe(createdProfileId);
    expect(resolved.agentProfileId).not.toBe(agent.id);

    const profiles = await listAgentProfiles();
    expect(profiles).toHaveLength(2);
    const spawned = profiles.find((p) => p.id === createdProfileId);
    expect(spawned?.name).toBe("Invoices agent");
    // Inherits the parent agent's tool grant as a least-privilege starting point.
    expect(spawned?.allowedTools).toEqual(["read_block"]);
  });

  it("rejects (via getPage guard) resolving a page that was not found", async () => {
    await expect(resolveOwnership("nope", "parent")).rejects.toThrow(/not found/);
  });

  it("reflects the assigned owner on the persisted page", async () => {
    const { finance } = await financeOwnedByFinanceAgent();
    const { page } = await createSubpage({ title: "Invoices", parentId: finance.id });
    await resolveOwnership(page.id, "new");
    const persisted = await getPage(page.id);
    expect(persisted?.agentProfileId).toBeTruthy();
  });
});
