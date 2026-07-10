// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Phase 2 Slice A — `composePageAgentSystemPrompt` + `buildPageAgentConfig` compose the system prompt from
// the structured profile fields (role / rules / skills / context) and deliberately ignore the legacy
// `systemPrompt` column. The page outline is appended as DATA, inside `<page_outline untrusted-data>`.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Page } from "@prisma/client";
import { prisma } from "../db.js";
import {
  buildPageAgentConfig,
  composePageAgentSystemPrompt,
} from "./agentConfig.js";
import type { AgentProfileView } from "../agentProfileRepo.js";
import { createPage } from "../pageRepo.js";

beforeAll(async () => {
  // No DB work, but the buildPageAgentConfig path reads from Prisma indirectly via getDefaultModel.
  // Provide a single workspace so the fallback model is stable across tests.
  await prisma.workspace.deleteMany();
  await prisma.workspace.create({
    data: { paletteId: "graphite", defaultModel: "openai/gpt-4o", fallbackModel: null },
  });
});
beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
  await prisma.agentProfile.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

function makeProfile(overrides: Partial<AgentProfileView> = {}): AgentProfileView {
  const now = new Date();
  return {
    id: "ap_test",
    name: "Finance",
    systemPrompt: "LEGACY — should be ignored by the composer",
    allowedTools: ["read_block", "apply_edits"],
    model: null,
    role: null,
    rules: null,
    skills: [],
    context: null,
    temperature: null,
    isMaster: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePage(title = "Finance page"): Page {
  // Hand-built Page row — `content` is an empty BlockNote doc (SPEC §6).
  return {
    id: "p_test",
    title,
    icon: null,
    parentId: null,
    order: 0,
    deletedAt: null,
    content: JSON.stringify([]),
    agentProfileId: "ap_test",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe("composePageAgentSystemPrompt (SPEC §8.4)", () => {
  it("falls back to the name-only header when role/rules/skills/context are empty", () => {
    const prompt = composePageAgentSystemPrompt(makePage(), makeProfile());
    expect(prompt).toContain(`You are the "Finance" agent for the page "Finance page".`);
    expect(prompt).toContain("read_block a block before you update, delete, or move it");
    // Legacy column never appears.
    expect(prompt).not.toContain("LEGACY");
  });

  it("appends a Role: clause when role is set", () => {
    const prompt = composePageAgentSystemPrompt(
      makePage(),
      makeProfile({ role: "Finance tracker" })
    );
    expect(prompt).toContain('Role: Finance tracker.');
  });

  it("appends a 'Rules you must follow' block when rules is set", () => {
    const prompt = composePageAgentSystemPrompt(
      makePage(),
      makeProfile({ rules: "Never invent numbers." })
    );
    expect(prompt).toContain("Rules you must follow:\nNever invent numbers.");
  });

  it("appends a 'Skills you have' line when skills is non-empty", () => {
    const prompt = composePageAgentSystemPrompt(
      makePage(),
      makeProfile({ skills: ["budgeting", "csv-cleanup"] })
    );
    expect(prompt).toContain("Skills you have: budgeting, csv-cleanup.");
  });

  it("appends a 'Context:' block when context is set", () => {
    const prompt = composePageAgentSystemPrompt(
      makePage(),
      makeProfile({ context: "Tracks household budget." })
    );
    expect(prompt).toContain("Context:\nTracks household budget.");
  });

  it("ignores the legacy systemPrompt column entirely", () => {
    const prompt = composePageAgentSystemPrompt(
      makePage(),
      makeProfile({ systemPrompt: "DO NOT LEAK" })
    );
    expect(prompt).not.toContain("DO NOT LEAK");
    expect(prompt).not.toContain("LEGACY");
    expect(prompt).not.toContain("systemPrompt");
  });
});

describe("buildPageAgentConfig (SPEC §7, §8.4)", () => {
  it("threads role/rules/skills/context into the system prompt and tags the agent", async () => {
    const profile = makeProfile({
      name: "Finance",
      role: "Finance tracker",
      rules: "No invented numbers.",
      skills: ["budgeting"],
      context: "Tracks the household budget.",
      allowedTools: ["read_block", "apply_edits"],
      temperature: 0.3,
    });
    const page = makePage();
    const config = await buildPageAgentConfig(page, profile);

    expect(config.label).toBe("Finance agent");
    expect(config.agentProfileId).toBe("ap_test");
    expect(config.tools.map((t) => t.name).sort()).toEqual(["apply_edits", "read_block"]);
    expect(config.temperature).toBe(0.3);

    // All four structured fields appear in the prompt.
    expect(config.systemPrompt).toContain("Role: Finance tracker.");
    expect(config.systemPrompt).toContain("No invented numbers.");
    expect(config.systemPrompt).toContain("Skills you have: budgeting.");
    expect(config.systemPrompt).toContain("Tracks the household budget.");

    // Legacy column never bleeds through.
    expect(config.systemPrompt).not.toContain("LEGACY");
    expect(config.systemPrompt).not.toContain("DO NOT LEAK");
  });

  it("wraps the page outline inside <page_outline untrusted-data> (§11.2)", async () => {
    const profile = makeProfile();
    const page = await createPage({
      title: "Plan",
      agentProfileId: profile.id,
      content: [
        { id: "b1", type: "h1", text: "Plan" },
        { id: "b2", type: "paragraph", text: "First paragraph" },
      ],
    });
    const config = await buildPageAgentConfig(page, profile);
    expect(config.systemPrompt).toContain("<page_outline untrusted-data>");
    expect(config.systemPrompt).toContain("</page_outline>");
    // The outline itself references the block ids (progressive disclosure, §7.2).
    expect(config.systemPrompt).toMatch(/\[b1\] h1/);
    expect(config.systemPrompt).toMatch(/\[b2\] paragraph/);
  });

  it("filters the advertised toolset down to allowedTools (least privilege, §11.2)", async () => {
    const profile = makeProfile({ allowedTools: ["read_block"] });
    const page = makePage();
    const config = await buildPageAgentConfig(page, profile);
    expect(config.tools.map((t) => t.name)).toEqual(["read_block"]);
  });

  it("passes a null temperature override when the profile leaves it null (gateway treats null as 'use default')", async () => {
    const profile = makeProfile({ temperature: null });
    const config = await buildPageAgentConfig(makePage(), profile);
    // The config carries the override through (null = "use the gateway default", unwrapped downstream by
    // ModelGateway.runTurn). It must never be undefined for a profile that explicitly set temperature: null
    // — only profiles that never set it should have no temperature key at all.
    expect(config.temperature).toBeNull();
  });
});