// SPDX-License-Identifier: AGPL-3.0-or-later
// Subpage ownership rule (SPEC §7, §8.3). When a subpage is created under a page that already has an
// owning agent, that agent must decide whether to OWN the subpage itself or SPAWN a fresh profile for
// it. This module models the decision as a service the chat layer drives — the live "agent asks the
// question" turn belongs to master-agent-chat; here we expose the question signal + the resolution.
import type { Page } from "@prisma/client";
import { createPage, getPage } from "./pageRepo.js";
import { createAgentProfile, getAgentProfile } from "./agentProfileRepo.js";
import { prisma } from "./db.js";

export type OwnershipChoice = "parent" | "new";

/** Raised alongside a freshly created subpage when its parent has an owning agent (SPEC §7). */
export interface OwnershipQuestion {
  parentAgentProfileId: string;
}

/**
 * Create a subpage under `parentId`. If the parent has an owning agent, also return the ownership
 * question the parent agent surfaces ("own it, or spawn a new profile?"). If the parent has no owner,
 * there is nothing to decide and `ownershipQuestion` is null.
 */
export async function createSubpage(input: {
  title: string;
  parentId: string;
}): Promise<{ page: Page; ownershipQuestion: OwnershipQuestion | null }> {
  const parent = await getPage(input.parentId);
  if (!parent) throw new Error(`createSubpage: parent "${input.parentId}" not found`);

  const page = await createPage({ title: input.title, parentId: input.parentId });
  const ownershipQuestion = parent.agentProfileId
    ? { parentAgentProfileId: parent.agentProfileId }
    : null;
  return { page, ownershipQuestion };
}

/**
 * Resolve the ownership question for a subpage.
 *   • "parent" → the subpage is owned by its parent's agent; no new profile is created (SPEC §7).
 *   • "new"    → a fresh agent profile (named after the subpage) is spawned and assigned to it.
 */
export async function resolveOwnership(
  pageId: string,
  choice: OwnershipChoice
): Promise<{ page: Page; createdProfileId: string | null }> {
  const page = await getPage(pageId);
  if (!page) throw new Error(`resolveOwnership: page "${pageId}" not found`);
  if (!page.parentId) throw new Error(`resolveOwnership: page "${pageId}" has no parent`);

  const parent = await getPage(page.parentId);
  if (!parent?.agentProfileId) {
    throw new Error(`resolveOwnership: parent of "${pageId}" has no owning agent`);
  }

  if (choice === "parent") {
    const updated = await prisma.page.update({
      where: { id: pageId },
      data: { agentProfileId: parent.agentProfileId },
    });
    return { page: updated, createdProfileId: null };
  }

  // choice === "new": inherit the parent agent's tool grant as a least-privilege starting point.
  const parentProfile = await getAgentProfile(parent.agentProfileId);
  const profile = await createAgentProfile({
    name: `${page.title} agent`,
    allowedTools: parentProfile?.allowedTools ?? [],
    model: parentProfile?.model ?? null,
  });
  const updated = await prisma.page.update({
    where: { id: pageId },
    data: { agentProfileId: profile.id },
  });
  return { page: updated, createdProfileId: profile.id };
}
