// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration tests for the per-page agent-profile REST routes (SPEC §7, §8.4, §11.2). Runs against the
// `MockProvider` so no live model is involved — this is the fast CI path (CLAUDE.md §14).
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildServer } from "./server.js";
import { generateToken, hashToken } from "./auth/token.js";
import { prisma } from "./db.js";

const VALID = generateToken();
let app: FastifyInstance;

beforeAll(async () => {
  await prisma.secret.deleteMany();
  app = await buildServer({ tokenHash: hashToken(VALID), masterKey: randomBytes(32) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });

describe("Agent profile REST routes (SPEC §7, §8.4, §11.2)", () => {
  beforeEach(async () => {
    await prisma.pageRevision.deleteMany();
    await prisma.page.deleteMany();
    await prisma.agentProfile.deleteMany();
  });

  it("GET /agents/tools returns the catalogue of editing + destructive tools", async () => {
    const res = await app.inject({ method: "GET", url: "/agents/tools", headers: auth(VALID) });
    expect(res.statusCode).toBe(200);
    const tools = res.json().tools as Array<{ name: string; description: string; destructive: boolean }>;
    expect(tools.length).toBeGreaterThan(0);
    const names = tools.map((t) => t.name);
    expect(names).toContain("read_block");
    expect(names).toContain("apply_edits");
    expect(names).toContain("delete_page");
    // The read tools are not destructive, the page-delete tool is.
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.read_block?.destructive).toBe(false);
    expect(byName.apply_edits?.destructive).toBe(false);
    expect(byName.delete_page?.destructive).toBe(true);
  });

  it("GET /agents lists existing profiles with decoded arrays", async () => {
    await prisma.agentProfile.create({
      data: {
        name: "Finance",
        role: "Finance tracker",
        rules: "No invented numbers.",
        skills: JSON.stringify(["budgeting"]),
        allowedTools: JSON.stringify(["read_block", "update_block"]),
        temperature: 0.2,
      },
    });

    const res = await app.inject({ method: "GET", url: "/agents", headers: auth(VALID) });
    expect(res.statusCode).toBe(200);
    const agents = res.json().agents as Array<Record<string, unknown>>;
    expect(agents).toHaveLength(1);
    expect(agents[0]?.name).toBe("Finance");
    expect(agents[0]?.allowedTools).toEqual(["read_block", "update_block"]);
    expect(agents[0]?.skills).toEqual(["budgeting"]);
    expect(agents[0]?.role).toBe("Finance tracker");
    expect(agents[0]?.temperature).toBe(0.2);
  });

  it("POST /agents creates a profile and returns 201", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents",
      headers: auth(VALID),
      payload: {
        name: "Finance",
        role: "Tracker",
        rules: "Cite row id when editing tables.",
        skills: ["budgeting"],
        allowedTools: ["read_block", "apply_edits"],
        context: "Household budget.",
        temperature: 0.3,
        model: "anthropic/claude-sonnet-5",
      },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json().agent as Record<string, unknown>;
    expect(created.name).toBe("Finance");
    expect(created.role).toBe("Tracker");
    expect(created.rules).toBe("Cite row id when editing tables.");
    expect(created.skills).toEqual(["budgeting"]);
    expect(created.allowedTools).toEqual(["read_block", "apply_edits"]);
    expect(created.context).toBe("Household budget.");
    expect(created.temperature).toBe(0.3);
    expect(created.model).toBe("anthropic/claude-sonnet-5");
  });

  it("POST /agents rejects a missing name with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents",
      headers: auth(VALID),
      payload: { allowedTools: ["read_block"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/name/);
  });

  it("POST /agents rejects an unknown tool name with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents",
      headers: auth(VALID),
      payload: { name: "Bogus", allowedTools: ["read_block", "totally-not-a-tool"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/unknown tool/);
  });

  it("POST /agents rejects a non-array allowedTools with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents",
      headers: auth(VALID),
      payload: { name: "Bogus", allowedTools: "read_block" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/string array/);
  });

  it("POST /agents rejects an out-of-range temperature with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents",
      headers: auth(VALID),
      payload: { name: "Hot", allowedTools: [], skills: [], temperature: 5 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/temperature/);
  });

  it("GET /agents/:id returns a single profile", async () => {
    const created = await prisma.agentProfile.create({
      data: { name: "Solo", allowedTools: JSON.stringify(["read_block"]) },
    });

    const res = await app.inject({
      method: "GET",
      url: `/agents/${created.id}`,
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().agent.id).toBe(created.id);
  });

  it("GET /agents/:id returns 404 for an unknown id", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/agents/nope",
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(404);
  });

  it("PATCH /agents/:id applies a partial update and returns the new view", async () => {
    const created = await prisma.agentProfile.create({
      data: { name: "Old", allowedTools: JSON.stringify(["read_block"]), skills: JSON.stringify([]) },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/agents/${created.id}`,
      headers: auth(VALID),
      payload: { name: "Renamed", skills: ["budgeting"], temperature: 0.4 },
    });
    expect(res.statusCode).toBe(200);
    const updated = res.json().agent as Record<string, unknown>;
    expect(updated.name).toBe("Renamed");
    expect(updated.skills).toEqual(["budgeting"]);
    expect(updated.temperature).toBe(0.4);
    // allowedTools untouched
    expect(updated.allowedTools).toEqual(["read_block"]);
  });

  it("PATCH /agents/:id returns 404 for an unknown id", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/agents/nope",
      headers: auth(VALID),
      payload: { name: "X" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("DELETE /agents/:id removes a profile", async () => {
    const created = await prisma.agentProfile.create({ data: { name: "Bye" } });
    const res = await app.inject({
      method: "DELETE",
      url: `/agents/${created.id}`,
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().removed).toBe(1);
    expect(await prisma.agentProfile.findUnique({ where: { id: created.id } })).toBeNull();
  });

  it("DELETE /agents/:id refuses to remove an isMaster profile with 409", async () => {
    const master = await prisma.agentProfile.create({
      data: { name: "Master", isMaster: true },
    });
    const res = await app.inject({
      method: "DELETE",
      url: `/agents/${master.id}`,
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/master/);
    // The row is still there.
    expect(await prisma.agentProfile.findUnique({ where: { id: master.id } })).toBeTruthy();
  });

  it("DELETE /agents/:id returns 404 for an unknown id", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/agents/nope",
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(404);
  });
});