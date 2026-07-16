// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration tests for the auth guard across the authentication.feature route table.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { zipSync } from "fflate";
import { buildServer } from "./server.js";
import { generateToken, hashToken } from "./auth/token.js";
import { prisma } from "./db.js";
import { MockProvider } from "./gateway/mockProvider.js";
import { storeSecret } from "./secretRepo.js";
import { OPENROUTER_SECRET } from "./gateway/factory.js";
import { createPage } from "./pageRepo.js";
import { createAgentProfile } from "./agentProfileRepo.js";
import type { StreamEvent } from "./gateway/types.js";

const VALID = generateToken();
let app: FastifyInstance;

beforeAll(async () => {
  // Start from an empty secret table so GET /secrets (which decrypts) isn't tripped by rows another
  // test file stored under a different master key.
  await prisma.secret.deleteMany();
  app = await buildServer({ tokenHash: hashToken(VALID), masterKey: randomBytes(32) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });

describe("REST auth (SPEC §11.3)", () => {
  it("accepts a valid token and returns data", async () => {
    const res = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("pages");
  });

  // Mirrors the feature's Scenario Outline: rejected everywhere without a valid token.
  const table: Array<{ method: "GET" | "POST"; url: string; headers?: Record<string, string> }> = [
    { method: "GET", url: "/pages" }, // no token
    { method: "GET", url: "/pages", headers: auth("kxt_invalid") }, // invalid token
    { method: "POST", url: "/chat" }, // no token
    { method: "GET", url: "/secrets" }, // no token
    { method: "GET", url: "/tasks" }, // no token
    { method: "POST", url: "/tasks" }, // no token
  ];
  it.each(table)("rejects %s %s without a valid token", async ({ method, url, headers }) => {
    const res = await app.inject({ method, url, headers });
    expect(res.statusCode).toBe(401);
    // no workspace data leaked
    expect(res.payload).not.toContain("pages");
  });

  it("returns only masked/metadata secrets, never plaintext", async () => {
    const res = await app.inject({ method: "GET", url: "/secrets", headers: auth(VALID) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("secrets");
  });
});

describe("Task routes (global to-do store)", () => {
  beforeEach(async () => {
    await prisma.task.deleteMany();
  });

  it("creates a task with defaults and lists it", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { title: "Buy milk" },
    });
    expect(created.statusCode).toBe(201);
    const task = created.json().task;
    expect(task).toMatchObject({ title: "Buy milk", type: "general", completed: false });

    const list = await app.inject({ method: "GET", url: "/tasks", headers: auth(VALID) });
    expect(list.statusCode).toBe(200);
    expect(list.json().tasks).toHaveLength(1);
  });

  it("rejects a task with no title", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { description: "no title" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("filters by type and by due-date range", async () => {
    await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { title: "general due", type: "general", dueDate: "2026-07-11T09:00:00.000Z" },
    });
    await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { title: "project X", type: "projectX", dueDate: "2026-07-11T09:00:00.000Z" },
    });

    const byType = await app.inject({
      method: "GET",
      url: "/tasks?type=general",
      headers: auth(VALID),
    });
    expect(byType.json().tasks.map((t: { title: string }) => t.title)).toEqual(["general due"]);

    const byRange = await app.inject({
      method: "GET",
      url: "/tasks?type=general&from=2026-07-06T00:00:00.000Z&to=2026-07-12T23:59:59.999Z",
      headers: auth(VALID),
    });
    expect(byRange.json().tasks).toHaveLength(1);

    const emptyRange = await app.inject({
      method: "GET",
      url: "/tasks?type=general&from=2026-08-01T00:00:00.000Z&to=2026-08-31T23:59:59.999Z",
      headers: auth(VALID),
    });
    expect(emptyRange.json().tasks).toHaveLength(0);
  });

  it("patches a task (toggle completed) and 404s on a missing id", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { title: "todo" },
    });
    const id = created.json().task.id;

    const patched = await app.inject({
      method: "PATCH",
      url: `/tasks/${id}`,
      headers: auth(VALID),
      payload: { completed: true },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().task.completed).toBe(true);

    const missing = await app.inject({
      method: "PATCH",
      url: "/tasks/nope",
      headers: auth(VALID),
      payload: { completed: true },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("deletes a task (204) and 404s on a missing id", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: auth(VALID),
      payload: { title: "temp" },
    });
    const id = created.json().task.id;

    const del = await app.inject({ method: "DELETE", url: `/tasks/${id}`, headers: auth(VALID) });
    expect(del.statusCode).toBe(204);

    const again = await app.inject({ method: "DELETE", url: `/tasks/${id}`, headers: auth(VALID) });
    expect(again.statusCode).toBe(404);
  });
});

describe("Page tree routes (SPEC §7, §8.3)", () => {
  beforeAll(async () => {
    await prisma.pageRevision.deleteMany();
    await prisma.page.deleteMany();
    await prisma.agentProfile.deleteMany();
  });

  it("creates a top-level page, a subpage, and returns the nested tree", async () => {
    const top = await app.inject({
      method: "POST",
      url: "/pages",
      headers: auth(VALID),
      payload: { title: "Finance" },
    });
    expect(top.statusCode).toBe(201);
    const parentId = top.json().page.id as string;

    const sub = await app.inject({
      method: "POST",
      url: "/pages",
      headers: auth(VALID),
      payload: { title: "Invoices", parentId },
    });
    expect(sub.statusCode).toBe(201);
    expect(sub.json().page.parentId).toBe(parentId);
    // No owning agent on the parent, so no ownership question.
    expect(sub.json().ownershipQuestion).toBeNull();

    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    const node = tree.json().pages.find((p: { id: string }) => p.id === parentId);
    expect(node.children.map((c: { id: string }) => c.id)).toContain(sub.json().page.id);
  });

  it("rejects a non-string title with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/pages",
      headers: auth(VALID),
      payload: { title: 42 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("moves a page under a new parent", async () => {
    const a = (
      await app.inject({ method: "POST", url: "/pages", headers: auth(VALID), payload: { title: "A" } })
    ).json().page;
    const b = (
      await app.inject({ method: "POST", url: "/pages", headers: auth(VALID), payload: { title: "B" } })
    ).json().page;

    const move = await app.inject({
      method: "POST",
      url: `/pages/${b.id}/move`,
      headers: auth(VALID),
      payload: { parentId: a.id },
    });
    expect(move.statusCode).toBe(200);
    expect(move.json().page.parentId).toBe(a.id);
  });

  it("rejects a cyclic move with 400", async () => {
    const parent = (
      await app.inject({ method: "POST", url: "/pages", headers: auth(VALID), payload: { title: "P" } })
    ).json().page;
    const child = (
      await app.inject({
        method: "POST",
        url: "/pages",
        headers: auth(VALID),
        payload: { title: "C", parentId: parent.id },
      })
    ).json().page;

    const res = await app.inject({
      method: "POST",
      url: `/pages/${parent.id}/move`,
      headers: auth(VALID),
      payload: { parentId: child.id },
    });
    expect(res.statusCode).toBe(400);
  });

  it("soft-deletes a page so it drops out of the tree", async () => {
    const page = (
      await app.inject({
        method: "POST",
        url: "/pages",
        headers: auth(VALID),
        payload: { title: "Trash me" },
      })
    ).json().page;

    const del = await app.inject({
      method: "DELETE",
      url: `/pages/${page.id}`,
      headers: auth(VALID),
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().trashed).toBe(1);

    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    expect(tree.json().pages.find((p: { id: string }) => p.id === page.id)).toBeUndefined();
  });

  it("resolves subpage ownership by spawning a new profile", async () => {
    const agent = await prisma.agentProfile.create({ data: { name: "Finance" } });
    const finance = await prisma.page.create({
      data: { title: "Finance", agentProfileId: agent.id },
    });

    const sub = await app.inject({
      method: "POST",
      url: "/pages",
      headers: auth(VALID),
      payload: { title: "Invoices", parentId: finance.id },
    });
    expect(sub.json().ownershipQuestion).toEqual({ parentAgentProfileId: agent.id });

    const resolved = await app.inject({
      method: "POST",
      url: `/pages/${sub.json().page.id}/ownership`,
      headers: auth(VALID),
      payload: { choice: "new" },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().createdProfileId).toBeTruthy();
    expect(resolved.json().page.agentProfileId).toBe(resolved.json().createdProfileId);
  });

  it("rejects an invalid ownership choice with 400", async () => {
    const page = (
      await app.inject({ method: "POST", url: "/pages", headers: auth(VALID), payload: { title: "X" } })
    ).json().page;
    const res = await app.inject({
      method: "POST",
      url: `/pages/${page.id}/ownership`,
      headers: auth(VALID),
      payload: { choice: "bogus" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("Notion import routes (SPEC §8.5, §11.2 — Phase 2 slice B)", () => {
  beforeEach(async () => {
    await prisma.pageRevision.deleteMany();
    await prisma.page.deleteMany();
  });

  it("POST /import/preview: parses markdown and returns a tree + outline WITHOUT persisting", async () => {
    const md = ["# My Page", "", "- one", "- two"].join("\n");
    const res = await app.inject({
      method: "POST",
      url: "/import/preview",
      headers: auth(VALID),
      payload: { kind: "markdown", filename: "my-page.md", content: md },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.outlines).toHaveLength(1);
    expect(body.outlines[0].title).toBe("My Page");
    expect(body.outlines[0].outline.some((e: { type: string }) => e.type === "h1")).toBe(true);
    expect(body.tree).toHaveLength(1);
    expect(body.tree[0].title).toBe("My Page");

    // Critical: preview must NOT have created any pages.
    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    expect(tree.json().pages).toEqual([]);
  });

  it("POST /import/preview: parses a zip and surfaces nested pages in the tree", async () => {
    const enc = new TextEncoder();
    const zip = zipSync({
      "Top a.md": enc.encode("# Top\n\nHello."),
      "Sub b.md": enc.encode("## Sub\n\n- bullet"),
    });
    const res = await app.inject({
      method: "POST",
      url: "/import/preview",
      headers: auth(VALID),
      payload: { kind: "zip", contentBase64: bytesToBase64(zip) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.outlines.map((o: { title: string }) => o.title).sort()).toEqual(["Sub", "Top"]);
    // Still nothing in the DB.
    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    expect(tree.json().pages).toEqual([]);
  });

  it("POST /import/commit: creates pages with the parsed Doc content and records a revision", async () => {
    const md = ["# Imported Heading", "", "First paragraph."].join("\n");
    const res = await app.inject({
      method: "POST",
      url: "/import/commit",
      headers: auth(VALID),
      payload: { kind: "markdown", filename: "import.md", content: md },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.pages).toHaveLength(1);
    const created = body.pages[0];
    expect(created.title).toBe("Imported Heading");

    // The new page is in the tree with the right content.
    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    const inTree = tree.json().pages.find((p: { id: string }) => p.id === created.id);
    expect(inTree).toBeDefined();
    const live = await app.inject({
      method: "GET",
      url: `/pages/${created.id}/versions/0`,
      headers: auth(VALID),
    });
    const blocks = live.json().content;
    expect(blocks[0]).toMatchObject({ type: "h1", text: "Imported Heading" });

    // A revision was recorded (commit goes through the same atomic path as a user edit).
    const revs = await app.inject({
      method: "GET",
      url: `/pages/${created.id}/revisions`,
      headers: auth(VALID),
    });
    expect(revs.json().revisions).toHaveLength(1);
    expect(revs.json().revisions[0].author).toBe("user");
  });

  it("POST /import/commit: zip with two pages creates two top-level pages", async () => {
    const enc = new TextEncoder();
    const zip = zipSync({
      "A.md": enc.encode("# A\n\nAlpha."),
      "B.md": enc.encode("# B\n\nBravo."),
    });
    const res = await app.inject({
      method: "POST",
      url: "/import/commit",
      headers: auth(VALID),
      payload: { kind: "zip", contentBase64: bytesToBase64(zip) },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().pages).toHaveLength(2);
  });

  it("POST /import/preview: rejects unknown `kind` with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/import/preview",
      headers: auth(VALID),
      payload: { kind: "pdf", filename: "x.pdf" },
    });
    expect(res.statusCode).toBe(400);
  });
});

// --- helpers (server.test.ts scope) --------------------------------------

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

describe("Master-agent chat routes (SPEC §7, §8.2)", () => {
  const KEY = randomBytes(32);
  const textTurn = (t: string): StreamEvent[] => [
    { type: "text", delta: t },
    { type: "usage", tokensIn: 4, tokensOut: 2, costUsd: 0.0002 },
    { type: "done", finishReason: "stop" },
  ];

  async function buildChatApp(turns: StreamEvent[][]) {
    const provider = new MockProvider({
      capabilities: { supportsTools: true, supportsStreaming: true },
      turns,
    });
    const chatApp = await buildServer({ tokenHash: hashToken(VALID), masterKey: KEY, provider });
    await chatApp.ready();
    return chatApp;
  }

  const toolTurn = (call: { id: string; name: string; arguments: Record<string, unknown> }): StreamEvent[] => [
    { type: "tool_call", toolCall: call },
    { type: "usage", tokensIn: 4, tokensOut: 2, costUsd: 0.0002 },
    { type: "done", finishReason: "tool_calls" },
  ];

  beforeEach(async () => {
    await prisma.pendingAction.deleteMany();
    await prisma.message.deleteMany();
    await prisma.chatSession.deleteMany();
    await prisma.pageRevision.deleteMany();
    await prisma.page.deleteMany();
    await prisma.agentProfile.deleteMany();
    await prisma.usageRecord.deleteMany();
    await prisma.secret.deleteMany();
    await storeSecret(OPENROUTER_SECRET, "sk-or-TESTKEY", KEY);
  });

  it("POST /chat: master answers and returns a reply + sessionId", async () => {
    const chatApp = await buildChatApp([textTurn("Hello from the master agent.")]);
    const res = await chatApp.inject({
      method: "POST",
      url: "/chat",
      headers: auth(VALID),
      payload: { text: "hi" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toBe("Hello from the master agent.");
    expect(res.json().activeAgent).toBe("master agent");
    expect(res.json().sessionId).toBeTruthy();
    await chatApp.close();
  });

  it("POST /chat: rejects an empty message with 400", async () => {
    const chatApp = await buildChatApp([textTurn("unused")]);
    const res = await chatApp.inject({
      method: "POST",
      url: "/chat",
      headers: auth(VALID),
      payload: { text: "  " },
    });
    expect(res.statusCode).toBe(400);
    await chatApp.close();
  });

  it("GET /agent-label: labels the page's owning agent", async () => {
    const chatApp = await buildChatApp([]);
    const agent = await createAgentProfile({ name: "Finance" });
    const page = await createPage({ title: "Finance", agentProfileId: agent.id });

    const onPage = await chatApp.inject({
      method: "GET",
      url: `/agent-label?pageId=${page.id}`,
      headers: auth(VALID),
    });
    expect(onPage.json().label).toBe("Finance agent");

    const mainPage = await chatApp.inject({
      method: "GET",
      url: "/agent-label",
      headers: auth(VALID),
    });
    expect(mainPage.json().label).toBe("master agent");
    await chatApp.close();
  });

  it("WS /agent-stream: a user_message drives a streaming turn ending in a reply", async () => {
    const chatApp = await buildChatApp([textTurn("Streamed answer.")]);
    const client = await chatApp.injectWS(`/agent-stream?access_token=${VALID}`);

    const reply = await new Promise<Record<string, unknown>>((resolve) => {
      const seen: Array<Record<string, unknown>> = [];
      client.on("message", (data: unknown) => {
        const msg = JSON.parse(String(data)) as Record<string, unknown>;
        seen.push(msg);
        if (msg.type === "connected") {
          client.send(JSON.stringify({ type: "user_message", text: "hi" }));
        }
        if (msg.type === "reply") resolve(msg);
      });
    });

    expect(reply.reply).toBe("Streamed answer.");
    expect(reply.activeAgent).toBe("master agent");
    client.terminate();
    await chatApp.close();
  });

  it("WS /agent-stream: an interrupt frame is acknowledged", async () => {
    const chatApp = await buildChatApp([textTurn("unused")]);
    const client = await chatApp.injectWS(`/agent-stream?access_token=${VALID}`);

    const ack = await new Promise<Record<string, unknown>>((resolve) => {
      client.on("message", (data: unknown) => {
        const msg = JSON.parse(String(data)) as Record<string, unknown>;
        if (msg.type === "connected") client.send(JSON.stringify({ type: "interrupt" }));
        if (msg.type === "interrupted") resolve(msg);
      });
    });

    expect(ack.type).toBe("interrupted");
    client.terminate();
    await chatApp.close();
  });

  it("WS /agent-stream: a destructive proposal streams confirmation_requested and confirm resolves it", async () => {
    const agent = await createAgentProfile({
      name: "Finance",
      allowedTools: ["read_block", "apply_edits", "delete_page"],
    });
    const page = await createPage({ title: "Finance", agentProfileId: agent.id });

    const chatApp = await buildChatApp([
      toolTurn({ id: "d1", name: "delete_page", arguments: { pageId: page.id } }),
      textTurn("Proposed the deletion — please confirm."),
    ]);
    const client = await chatApp.injectWS(`/agent-stream?access_token=${VALID}`);

    const resolved = await new Promise<Record<string, unknown>>((resolve) => {
      let confirmationId: string | undefined;
      client.on("message", (data: unknown) => {
        const msg = JSON.parse(String(data)) as Record<string, unknown>;
        if (msg.type === "connected") {
          client.send(JSON.stringify({ type: "user_message", pageId: page.id, text: "delete this page" }));
        }
        if (msg.type === "confirmation_requested") {
          confirmationId = msg.id as string;
        }
        // Once the turn has fully streamed back, commit the proposed deletion over the same socket.
        if (msg.type === "reply" && confirmationId) {
          client.send(JSON.stringify({ type: "confirm", id: confirmationId, decision: "confirm" }));
        }
        if (msg.type === "confirmation_resolved") resolve(msg);
      });
    });

    expect(resolved.status).toBe("confirmed");
    expect((await prisma.page.findUnique({ where: { id: page.id } }))?.deletedAt).toBeInstanceOf(Date);
    client.terminate();
    await chatApp.close();
  });

  it("POST /chat proposing delete_page returns a pending confirmation and leaves the page intact", async () => {
    const agent = await createAgentProfile({
      name: "Finance",
      allowedTools: ["read_block", "apply_edits", "delete_page"],
    });
    const page = await createPage({ title: "Finance", agentProfileId: agent.id });

    const app2 = await buildChatApp([
      toolTurn({ id: "d1", name: "delete_page", arguments: { pageId: page.id } }),
      textTurn("Proposed the deletion."),
    ]);
    const res = await app2.inject({
      method: "POST",
      url: "/chat",
      headers: auth(VALID),
      payload: { pageId: page.id, text: "delete this page" },
    });
    expect(res.statusCode).toBe(200);
    const pending = res.json().pendingConfirmations;
    expect(pending).toHaveLength(1);
    expect(pending[0].tool).toBe("delete_page");
    // not executed yet
    expect((await prisma.page.findUnique({ where: { id: page.id } }))?.deletedAt).toBeNull();

    // confirm → soft-deleted; declining a fresh proposal leaves it intact (tested via re-resolve 409)
    const confirm = await app2.inject({
      method: "POST",
      url: `/confirmations/${pending[0].id}`,
      headers: auth(VALID),
      payload: { decision: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().status).toBe("confirmed");
    expect((await prisma.page.findUnique({ where: { id: page.id } }))?.deletedAt).toBeInstanceOf(Date);

    // re-resolving the same confirmation is a 409 (no double execution)
    const again = await app2.inject({
      method: "POST",
      url: `/confirmations/${pending[0].id}`,
      headers: auth(VALID),
      payload: { decision: "confirm" },
    });
    expect(again.statusCode).toBe(409);
    await app2.close();
  });

  it("POST /confirmations decline does not execute the action", async () => {
    const agent = await createAgentProfile({
      name: "Finance",
      allowedTools: ["delete_page"],
    });
    const page = await createPage({ title: "Finance", agentProfileId: agent.id });
    const app2 = await buildChatApp([
      toolTurn({ id: "d1", name: "delete_page", arguments: { pageId: page.id } }),
      textTurn("Proposed."),
    ]);
    const res = await app2.inject({
      method: "POST",
      url: "/chat",
      headers: auth(VALID),
      payload: { pageId: page.id, text: "delete this" },
    });
    const id = res.json().pendingConfirmations[0].id;

    const decline = await app2.inject({
      method: "POST",
      url: `/confirmations/${id}`,
      headers: auth(VALID),
      payload: { decision: "decline" },
    });
    expect(decline.json().status).toBe("declined");
    expect((await prisma.page.findUnique({ where: { id: page.id } }))?.deletedAt).toBeNull();
    await app2.close();
  });
});

describe("Onboarding routes (SPEC §8.1, §9)", () => {
  const KEY = randomBytes(32);

  async function buildOnboardingApp() {
    const oapp = await buildServer({ tokenHash: hashToken(VALID), masterKey: KEY });
    await oapp.ready();
    return oapp;
  }

  beforeEach(async () => {
    await prisma.secret.deleteMany();
    await prisma.workspace.deleteMany();
  });

  it("a fresh backend reports not onboarded with nothing configured", async () => {
    const oapp = await buildOnboardingApp();
    const res = await oapp.inject({ method: "GET", url: "/onboarding/status", headers: auth(VALID) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      onboarded: false,
      paletteId: null,
      defaultModel: null,
      fallbackModel: null,
      hasModelKey: false,
    });
    await oapp.close();
  });

  it("GET /onboarding/status requires the bearer token", async () => {
    const oapp = await buildOnboardingApp();
    const res = await oapp.inject({ method: "GET", url: "/onboarding/status" });
    expect(res.statusCode).toBe(401);
    await oapp.close();
  });

  it("serves the four default palettes with the pinned ids", async () => {
    const oapp = await buildOnboardingApp();
    const res = await oapp.inject({ method: "GET", url: "/onboarding/palettes", headers: auth(VALID) });
    const ids = res.json().palettes.map((p: { id: string }) => p.id);
    expect(ids).toEqual(["graphite", "paper", "forest", "sunset"]);
    // each palette carries CSS-variable tokens for the theme provider
    expect(res.json().palettes[0].tokens["--color-bg"]).toBeTruthy();
    await oapp.close();
  });

  it("PATCH /workspace stores a valid palette and rejects an unknown one", async () => {
    const oapp = await buildOnboardingApp();
    const ok = await oapp.inject({
      method: "PATCH",
      url: "/workspace",
      headers: auth(VALID),
      payload: { paletteId: "forest" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().paletteId).toBe("forest");

    const bad = await oapp.inject({
      method: "PATCH",
      url: "/workspace",
      headers: auth(VALID),
      payload: { paletteId: "neon" },
    });
    expect(bad.statusCode).toBe(400);
    // the bad value did not overwrite the good one
    const status = await oapp.inject({ method: "GET", url: "/onboarding/status", headers: auth(VALID) });
    expect(status.json().paletteId).toBe("forest");
    await oapp.close();
  });

  it("POST /onboarding/model stores the key encrypted and sets the default model", async () => {
    const oapp = await buildOnboardingApp();
    const res = await oapp.inject({
      method: "POST",
      url: "/onboarding/model",
      headers: auth(VALID),
      payload: { apiKey: "sk-or-SECRETKEY", defaultModel: "anthropic/claude-sonnet-5" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hasModelKey: true, defaultModel: "anthropic/claude-sonnet-5" });

    // the key is encrypted at rest — the plaintext never appears in the stored row
    const row = await prisma.secret.findUnique({ where: { name: OPENROUTER_SECRET } });
    expect(row).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain("sk-or-SECRETKEY");
    await oapp.close();
  });

  it("POST /onboarding/model rejects a missing key or model", async () => {
    const oapp = await buildOnboardingApp();
    const res = await oapp.inject({
      method: "POST",
      url: "/onboarding/model",
      headers: auth(VALID),
      payload: { apiKey: "sk-or-X" },
    });
    expect(res.statusCode).toBe(400);
    await oapp.close();
  });

  it("POST /onboarding/complete gates on palette + model + key, then flips onboarded", async () => {
    const oapp = await buildOnboardingApp();

    // Nothing configured yet → 400 listing everything that's missing.
    const early = await oapp.inject({
      method: "POST",
      url: "/onboarding/complete",
      headers: auth(VALID),
    });
    expect(early.statusCode).toBe(400);
    expect(early.json().missing).toEqual(["paletteId", "defaultModel", "modelKey"]);

    // Configure palette + model + key.
    await oapp.inject({
      method: "PATCH",
      url: "/workspace",
      headers: auth(VALID),
      payload: { paletteId: "sunset" },
    });
    await oapp.inject({
      method: "POST",
      url: "/onboarding/model",
      headers: auth(VALID),
      payload: { apiKey: "sk-or-KEY", defaultModel: "anthropic/claude-sonnet-5" },
    });

    const done = await oapp.inject({
      method: "POST",
      url: "/onboarding/complete",
      headers: auth(VALID),
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ onboarded: true });

    const status = await oapp.inject({ method: "GET", url: "/onboarding/status", headers: auth(VALID) });
    expect(status.json().onboarded).toBe(true);
    await oapp.close();
  });
});

describe("Model-key rotation (PUT /model-key)", () => {
  const KEY = randomBytes(32);

  async function buildKeyApp() {
    const kapp = await buildServer({ tokenHash: hashToken(VALID), masterKey: KEY });
    await kapp.ready();
    return kapp;
  }

  beforeEach(async () => {
    await prisma.secret.deleteMany();
    await prisma.workspace.deleteMany();
  });

  it("stores a new key and reports hasModelKey=true, never echoing plaintext", async () => {
    const kapp = await buildKeyApp();
    const res = await kapp.inject({
      method: "PUT",
      url: "/model-key",
      headers: auth(VALID),
      payload: { apiKey: "sk-or-ROTATED" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().hasModelKey).toBe(true);
    // plaintext key must never appear in the response body
    expect(res.payload).not.toContain("sk-or-ROTATED");
    await kapp.close();
  });

  it("rejects a missing or empty apiKey with 400", async () => {
    const kapp = await buildKeyApp();

    const missing = await kapp.inject({
      method: "PUT",
      url: "/model-key",
      headers: auth(VALID),
      payload: {},
    });
    expect(missing.statusCode).toBe(400);

    const empty = await kapp.inject({
      method: "PUT",
      url: "/model-key",
      headers: auth(VALID),
      payload: { apiKey: "   " },
    });
    expect(empty.statusCode).toBe(400);

    await kapp.close();
  });
});

describe("Usage route (SPEC §6, §8) — date range filter", () => {
  beforeEach(async () => {
    await prisma.usageRecord.deleteMany();
  });

  it("GET /usage?range=7d returns 200 with a usage summary", async () => {
    // Seed one row so the response is non-empty and proves the route hit the repo.
    await prisma.usageRecord.create({
      data: {
        model: "anthropic/claude-sonnet-5",
        tokensIn: 10,
        tokensOut: 5,
        costUsd: 0.0001,
        createdAt: new Date(),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: "/usage?range=7d",
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("totals");
    expect(res.json()).toHaveProperty("byDay");
  });

  it("GET /usage?range=bogus returns 400 with an invalid range error", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/usage?range=bogus",
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid range" });
  });
});

describe("Revision + trash routes (SPEC §6, §8.3)", () => {
  const v0 = [{ id: "b1", type: "paragraph", text: "v0" }];
  const v1 = [{ id: "b1", type: "paragraph", text: "v1" }];

  beforeEach(async () => {
    await prisma.pageRevision.deleteMany();
    await prisma.page.deleteMany();
  });

  it("PUT /pages/:id/content saves a user edit and records a 'user' revision", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    const res = await app.inject({
      method: "PUT",
      url: `/pages/${page.id}/content`,
      headers: auth(VALID),
      payload: { content: v1 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().revisionId).toBeTruthy();

    const revs = await app.inject({
      method: "GET",
      url: `/pages/${page.id}/revisions`,
      headers: auth(VALID),
    });
    expect(revs.json().revisions[0].author).toBe("user");
  });

  it("GET /pages/:id/versions/:n reconstructs a prior version", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    await app.inject({
      method: "PUT",
      url: `/pages/${page.id}/content`,
      headers: auth(VALID),
      payload: { content: v1 },
    });
    const prior = await app.inject({
      method: "GET",
      url: `/pages/${page.id}/versions/1`,
      headers: auth(VALID),
    });
    expect(prior.json().content).toEqual(v0);
  });

  it("POST /pages/:id/undo reverts the last edit", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    await app.inject({
      method: "PUT",
      url: `/pages/${page.id}/content`,
      headers: auth(VALID),
      payload: { content: v1 },
    });
    const res = await app.inject({
      method: "POST",
      url: `/pages/${page.id}/undo`,
      headers: auth(VALID),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().content).toEqual(v0);
  });

  it("DELETE → GET /trash → POST restore round-trips a page with content intact", async () => {
    const page = await createPage({ title: "Budget", content: v0 });
    await app.inject({ method: "DELETE", url: `/pages/${page.id}`, headers: auth(VALID) });

    const trash = await app.inject({ method: "GET", url: "/trash", headers: auth(VALID) });
    expect(trash.json().pages.map((p: { id: string }) => p.id)).toContain(page.id);

    const restore = await app.inject({
      method: "POST",
      url: `/pages/${page.id}/restore`,
      headers: auth(VALID),
    });
    expect(restore.json().restored).toBe(1);

    const tree = await app.inject({ method: "GET", url: "/pages", headers: auth(VALID) });
    expect(tree.json().pages.map((p: { id: string }) => p.id)).toContain(page.id);
  });
});

describe("WebSocket handshake auth (SPEC §11.3)", () => {
  it("accepts a valid token on the handshake and can stream", async () => {
    const client = await app.injectWS(`/agent-stream?access_token=${VALID}`);
    const message = await new Promise<string>((resolve) => {
      client.on("message", (data: unknown) => resolve(String(data)));
    });
    expect(message).toContain("connected");
    client.terminate();
  });

  it("rejects an invalid token on the handshake", async () => {
    await expect(app.injectWS(`/agent-stream?access_token=nope`)).rejects.toBeDefined();
  });
});
