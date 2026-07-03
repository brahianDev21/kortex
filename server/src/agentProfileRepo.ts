// SPDX-License-Identifier: AGPL-3.0-or-later
// AgentProfile persistence (SPEC §7 subpage rule, §11.2). `allowedTools` is stored as a JSON string in
// the DB and (de)serialized here to a plain array, mirroring how pageRepo handles BlockNote `content`.
import type { AgentProfile } from "@prisma/client";
import { prisma } from "./db.js";

/** An AgentProfile with `allowedTools` decoded to an array (the shape callers work with). */
export type AgentProfileView = Omit<AgentProfile, "allowedTools"> & { allowedTools: string[] };

function toView(profile: AgentProfile): AgentProfileView {
  return { ...profile, allowedTools: JSON.parse(profile.allowedTools) as string[] };
}

export async function createAgentProfile(input: {
  name: string;
  systemPrompt?: string | null;
  allowedTools?: string[];
  model?: string | null;
}): Promise<AgentProfileView> {
  const profile = await prisma.agentProfile.create({
    data: {
      name: input.name,
      systemPrompt: input.systemPrompt ?? null,
      allowedTools: JSON.stringify(input.allowedTools ?? []),
      model: input.model ?? null,
    },
  });
  return toView(profile);
}

export async function getAgentProfile(id: string): Promise<AgentProfileView | null> {
  const profile = await prisma.agentProfile.findUnique({ where: { id } });
  return profile ? toView(profile) : null;
}

export async function listAgentProfiles(): Promise<AgentProfileView[]> {
  const profiles = await prisma.agentProfile.findMany({ orderBy: { createdAt: "asc" } });
  return profiles.map(toView);
}
