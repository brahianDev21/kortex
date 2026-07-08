// SPDX-License-Identifier: AGPL-3.0-or-later
//
// AgentProfile persistence (SPEC §7 subpage rule, §8.4, §11.2). `allowedTools` and `skills` are stored
// as JSON strings in the DB and (de)serialized here to plain arrays, mirroring how pageRepo handles
// BlockNote `content`. Phase 2 Slice A: profile composition now reads from role/rules/skills/context
// instead of the legacy `systemPrompt` column.
import type { AgentProfile } from "@prisma/client";
import { prisma } from "./db.js";

/** Fields the caller can write through create / update. */
export interface AgentProfileInput {
  name: string;
  systemPrompt?: string | null;
  allowedTools?: string[];
  model?: string | null;
  role?: string | null;
  rules?: string | null;
  skills?: string[];
  context?: string | null;
  temperature?: number | null;
  isMaster?: boolean;
}

/** Fields the caller can write through update (all optional). */
export type AgentProfilePatch = Partial<Omit<AgentProfileInput, "name">> & {
  name?: string;
};

/** An AgentProfile with `allowedTools` and `skills` decoded to arrays (the shape callers work with). */
export type AgentProfileView = Omit<AgentProfile, "allowedTools" | "skills"> & {
  allowedTools: string[];
  skills: string[];
};

function decodeLists<T extends { allowedTools: string; skills: string }>(
  profile: T
): Omit<T, "allowedTools" | "skills"> & { allowedTools: string[]; skills: string[] } {
  return {
    ...profile,
    allowedTools: JSON.parse(profile.allowedTools) as string[],
    skills: JSON.parse(profile.skills) as string[],
  };
}

function toView(profile: AgentProfile): AgentProfileView {
  return decodeLists(profile);
}

/** Build the Prisma `data` payload for writes, encoding JSON-array columns. */
function toData(input: AgentProfileInput): {
  name: string;
  systemPrompt: string | null;
  allowedTools: string;
  model: string | null;
  role: string | null;
  rules: string | null;
  skills: string;
  context: string | null;
  temperature: number | null;
  isMaster: boolean;
} {
  return {
    name: input.name,
    systemPrompt: input.systemPrompt ?? null,
    allowedTools: JSON.stringify(input.allowedTools ?? []),
    model: input.model ?? null,
    role: input.role ?? null,
    rules: input.rules ?? null,
    skills: JSON.stringify(input.skills ?? []),
    context: input.context ?? null,
    temperature: input.temperature ?? null,
    isMaster: input.isMaster ?? false,
  };
}

/** Build the Prisma `data` payload for a partial update, encoding JSON-array columns only when set. */
function toPatchData(patch: AgentProfilePatch): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.systemPrompt !== undefined) data.systemPrompt = patch.systemPrompt;
  if (patch.allowedTools !== undefined) data.allowedTools = JSON.stringify(patch.allowedTools);
  if (patch.model !== undefined) data.model = patch.model;
  if (patch.role !== undefined) data.role = patch.role;
  if (patch.rules !== undefined) data.rules = patch.rules;
  if (patch.skills !== undefined) data.skills = JSON.stringify(patch.skills);
  if (patch.context !== undefined) data.context = patch.context;
  if (patch.temperature !== undefined) data.temperature = patch.temperature;
  if (patch.isMaster !== undefined) data.isMaster = patch.isMaster;
  return data;
}

export async function createAgentProfile(input: AgentProfileInput): Promise<AgentProfileView> {
  const profile = await prisma.agentProfile.create({ data: toData(input) });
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

/**
 * Apply a partial patch to an agent profile. Returns the updated view, or `null` if no row matched
 * `id`. JSON-array columns (`allowedTools`, `skills`) are re-encoded before write.
 */
export async function updateAgentProfile(
  id: string,
  patch: AgentProfilePatch
): Promise<AgentProfileView | null> {
  try {
    const profile = await prisma.agentProfile.update({
      where: { id },
      data: toPatchData(patch),
    });
    return toView(profile);
  } catch (err) {
    // Prisma's P2025 ("record not found") surfaces as a thrown error here; treat it as a no-op so
    // callers can branch on null without try/catch.
    if ((err as { code?: string }).code === "P2025") return null;
    throw err;
  }
}

/** Delete an agent profile by id. Returns the number of rows removed (0 if none). */
export async function deleteAgentProfile(id: string): Promise<number> {
  try {
    const result = await prisma.agentProfile.delete({ where: { id } });
    return result ? 1 : 0;
  } catch (err) {
    if ((err as { code?: string }).code === "P2025") return 0;
    throw err;
  }
}