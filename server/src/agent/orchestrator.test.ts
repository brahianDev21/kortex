// SPDX-License-Identifier: AGPL-3.0-or-later
// Master-agent chat + routing, fully deterministic via MockProvider (master-agent-chat.feature, SPEC §14).
// Covers: master answers directly, master routes to a page agent that edits, agent labeling, reactive-
// only (no request ⇒ no calls), and attribution (user+assistant messages tied to the session).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "../db.js";
import { ModelGateway } from "../gateway/modelGateway.js";
import { MockProvider } from "../gateway/mockProvider.js";
import { recordUsage } from "../usageRepo.js";
import { AgentOrchestrator } from "./orchestrator.js";
import { activeAgentLabel } from "./agentConfig.js";
import { createPage, getPageContent } from "../pageRepo.js";
import { createAgentProfile } from "../agentProfileRepo.js";
import { findBlock } from "../doc/document.js";
import { listMessages } from "../chatRepo.js";
import type { StreamEvent, ToolCall } from "../gateway/types.js";
import type { Doc } from "../doc/types.js";

const FULL = { supportsTools: true, supportsStreaming: true };

const textTurn = (text: string): StreamEvent[] => [
  { type: "text", delta: text },
  { type: "usage", tokensIn: 5, tokensOut: 3, costUsd: 0.0004 },
  { type: "done", finishReason: "stop" },
];
const toolTurn = (call: ToolCall): StreamEvent[] => [
  { type: "tool_call", toolCall: call },
  { type: "usage", tokensIn: 8, tokensOut: 2, costUsd: 0.0003 },
  { type: "done", finishReason: "tool_calls" },
];

const gatewayWith = (provider: MockProvider) =>
  new ModelGateway({
    provider,
    getApiKey: async () => "sk-or-TEST",
    recordUsage,
    logger: { warn: () => {} },
  });

const financeDoc = (): Doc => [
  { id: "b_01", type: "h1", text: "Budget" },
  { id: "b_02", type: "paragraph", text: "Rent is the largest monthly cost" },
];

beforeEach(async () => {
  await prisma.message.deleteMany();
  await prisma.chatSession.deleteMany();
  await prisma.pendingAction.deleteMany();
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
  await prisma.agentProfile.deleteMany();
  await prisma.usageRecord.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("AgentOrchestrator (master-agent-chat)", () => {
  it("master answers a general question directly and logs usage for the master agent", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [textTurn("Hello! How can I help?")] });
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const result = await orch.handleUserMessage({ text: "hi there" });

    expect(result.reply).toBe("Hello! How can I help?");
    expect(result.activeAgent).toBe("master agent");
    expect(result.routedTo).toBeNull();
    const usage = await prisma.usageRecord.findMany();
    expect(usage).toHaveLength(1);
    expect(usage[0]?.agentProfileId).toBe("master");
    // no page was touched
    expect(await prisma.pageRevision.count()).toBe(0);
  });

  it("master routes a request to the page agent, which edits the page", async () => {
    const finance = await createAgentProfile({
      name: "Finance",
      allowedTools: ["read_block", "apply_edits"],
    });
    const page = await createPage({
      title: "Finance",
      content: financeDoc(),
      agentProfileId: finance.id,
    });

    // Turn order: master routes → Finance reads → Finance edits → Finance final → master final.
    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({
          id: "m1",
          name: "route_to_page",
          arguments: { pageId: page.id, instruction: "add a row to the Finance budget" },
        }),
        toolTurn({ id: "f1", name: "read_block", arguments: { id: "b_02" } }),
        toolTurn({
          id: "f2",
          name: "apply_edits",
          arguments: {
            ops: [{ kind: "update_block", id: "b_02", patch: { text: "Rent, Groceries" } }],
            summary: "add a row",
          },
        }),
        textTurn("Added the row."),
        textTurn("Done — the Finance agent added the row."),
      ],
    });

    const events: string[] = [];
    const orch = new AgentOrchestrator(gatewayWith(provider));
    const result = await orch.handleUserMessage({ text: "add a row to my Finance budget" }, (e) =>
      events.push(e.type)
    );

    // master routed and produced the final reply
    expect(result.routedTo).toBe(page.id);
    expect(result.reply).toBe("Done — the Finance agent added the row.");
    // the Finance agent actually performed the edit, transactionally, with one revision
    expect(findBlock((await getPageContent(page.id))!, "b_02")?.text).toBe("Rent, Groceries");
    const revs = await prisma.pageRevision.findMany({ where: { pageId: page.id } });
    expect(revs).toHaveLength(1);
    expect(revs[0]?.author).toBe("agent");
    expect(revs[0]?.agentProfileId).toBe(finance.id);
    // usage is attributed to BOTH the master and the Finance agent
    const agents = (await prisma.usageRecord.findMany()).map((u) => u.agentProfileId);
    expect(agents).toContain("master");
    expect(agents).toContain(finance.id);
    // the WS stream saw the handoff marker
    expect(events).toContain("agent_switch");
  });

  it("labels the active agent for the floating assistant", async () => {
    const finance = await createAgentProfile({ name: "Finance" });
    const page = await createPage({ title: "Finance", agentProfileId: finance.id });
    expect(await activeAgentLabel(page.id)).toBe("Finance agent");
    expect(await activeAgentLabel(null)).toBe("master agent");
  });

  it("master creates a top-level page via create_page and emits page_created", async () => {
    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({ id: "m1", name: "create_page", arguments: { title: "gym" } }),
        textTurn('Created the "gym" page.'),
      ],
    });
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const result = await orch.handleUserMessage({ text: 'create a page called "gym"' }, (e) =>
      events.push(e as { type: string })
    );

    expect(result.reply).toBe('Created the "gym" page.');
    const page = await prisma.page.findFirst({ where: { title: "gym" } });
    expect(page).not.toBeNull();
    expect(page?.parentId).toBeNull();
    const created = events.find((e) => e.type === "page_created");
    expect(created).toBeDefined();
    expect(created?.pageId).toBe(page?.id);
    expect(created?.title).toBe("gym");
  });

  it("master creates a subpage via create_page when parentId is given", async () => {
    const parent = await createPage({ title: "Fitness" });

    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({
          id: "m1",
          name: "create_page",
          arguments: { title: "gym", parentId: parent.id },
        }),
        textTurn('Created "gym" under "Fitness".'),
      ],
    });
    const orch = new AgentOrchestrator(gatewayWith(provider));

    await orch.handleUserMessage({ text: 'create "gym" under Fitness' });

    const page = await prisma.page.findFirst({ where: { title: "gym" } });
    expect(page?.parentId).toBe(parent.id);
  });

  it("replays prior session messages so a follow-up turn has real context", async () => {
    const provider = new MockProvider({
      capabilities: FULL,
      turns: [textTurn("I can help with that."), textTurn("Continuing now.")],
    });
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const first = await orch.handleUserMessage({ text: "start a task" });
    await orch.handleUserMessage({ text: "continue with the task", sessionId: first.sessionId });

    // The second call's messages must include the FIRST turn's user + assistant content, not just the
    // bare [system, current-user] pair the orchestrator used to send.
    const secondMessages = provider.seenMessages[1] ?? [];
    const roles = secondMessages.map((m) => m.role);
    expect(roles).toEqual(["system", "user", "assistant", "user"]);
    expect(secondMessages[1]?.content).toBe("start a task");
    expect(secondMessages[2]?.content).toBe("I can help with that.");
    expect(secondMessages[3]?.content).toBe("continue with the task");
  });

  it("page agent creates a subpage via create_subpage, auto-owned by itself", async () => {
    const finance = await createAgentProfile({
      name: "Finance",
      allowedTools: ["read_block", "apply_edits", "create_subpage"],
    });
    const page = await createPage({ title: "Finance", content: financeDoc(), agentProfileId: finance.id });

    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({ id: "p1", name: "create_subpage", arguments: { title: "Q1 budget" } }),
        textTurn('Created "Q1 budget" under Finance.'),
      ],
    });
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const result = await orch.handleUserMessage(
      { pageId: page.id, text: "create a subpage for Q1 budget" },
      (e) => events.push(e as { type: string })
    );

    expect(result.reply).toBe('Created "Q1 budget" under Finance.');
    const sub = await prisma.page.findFirst({ where: { title: "Q1 budget" } });
    expect(sub).not.toBeNull();
    expect(sub?.parentId).toBe(page.id);
    // Ownership auto-resolves to the creating agent — no ambiguity dialog for a self-created subpage.
    expect(sub?.agentProfileId).toBe(finance.id);
    const created = events.find((e) => e.type === "page_created");
    expect(created?.pageId).toBe(sub?.id);
  });

  it("is reactive: with no user message, no model call and no usage happen", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [textTurn("should not run")] });
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _orch = new AgentOrchestrator(gatewayWith(provider));
    // deliberately send nothing
    await new Promise((r) => setTimeout(r, 20));
    expect(provider.seenMessages).toHaveLength(0);
    expect(await prisma.usageRecord.count()).toBe(0);
  });

  it("attributes each turn to the session: persists user + assistant messages", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [textTurn("Sure.")] });
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const result = await orch.handleUserMessage({ text: "what can you do?" });
    const msgs = await listMessages(result.sessionId);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(msgs[0]?.content).toBe("what can you do?");
    expect(msgs[1]?.content).toBe("Sure.");
    expect(msgs[1]?.agentProfileId).toBe("master");
  });

  it("surfaces a destructive proposal live: emits confirmation_requested and does not execute it", async () => {
    const finance = await createAgentProfile({
      name: "Finance",
      allowedTools: ["read_block", "apply_edits", "delete_page"],
    });
    const page = await createPage({ title: "Finance", content: financeDoc(), agentProfileId: finance.id });

    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({ id: "d1", name: "delete_page", arguments: { pageId: page.id } }),
        textTurn("I've proposed deleting the page — please confirm."),
      ],
    });
    const orch = new AgentOrchestrator(gatewayWith(provider));

    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const result = await orch.handleUserMessage({ pageId: page.id, text: "delete this page" }, (e) =>
      events.push(e as { type: string })
    );

    // The proposal was streamed live AND returned in the terminal payload — but not executed.
    const requested = events.find((e) => e.type === "confirmation_requested");
    expect(requested).toBeDefined();
    expect(requested?.tool).toBe("delete_page");
    expect(result.pendingConfirmations).toHaveLength(1);
    expect(result.pendingConfirmations[0]?.tool).toBe("delete_page");
    // page still live (not soft-deleted), matching id on the streamed event and the pending row
    expect(requested?.id).toBe(result.pendingConfirmations[0]?.id);
    expect(await getPageContent(page.id)).not.toBeNull();
    expect(await prisma.pendingAction.count({ where: { status: "pending" } })).toBe(1);
  });

  it("interrupt: a halted turn reports interrupted and still persists the assistant message", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [textTurn("should not run")] });
    const orch = new AgentOrchestrator(gatewayWith(provider));
    const controller = new AbortController();
    controller.abort(); // interrupt before the turn can open a model call

    const result = await orch.handleUserMessage({ text: "hi" }, undefined, controller.signal);

    expect(result.interrupted).toBe(true);
    expect(provider.seenMessages).toHaveLength(0); // no model turn opened
    // the halted turn's (empty) assistant message is still committed to history
    const msgs = await listMessages(result.sessionId);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("enforces least privilege: a page agent without apply_edits cannot mutate the page", async () => {
    const readonly = await createAgentProfile({ name: "Viewer", allowedTools: ["read_block"] });
    const page = await createPage({
      title: "Notes",
      content: financeDoc(),
      agentProfileId: readonly.id,
    });
    // The model tries to edit, but apply_edits isn't in the toolset — the gateway won't run it.
    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        toolTurn({
          id: "x1",
          name: "apply_edits",
          arguments: { ops: [{ kind: "update_block", id: "b_02", patch: { text: "hacked" } }] },
        }),
        textTurn("I can only read this page."),
      ],
    });
    const orch = new AgentOrchestrator(gatewayWith(provider));
    await orch.handleUserMessage({ pageId: page.id, text: "change the rent line" });

    // page unchanged, no revision written
    expect(findBlock((await getPageContent(page.id))!, "b_02")?.text).toBe(
      "Rent is the largest monthly cost"
    );
    expect(await prisma.pageRevision.count()).toBe(0);
  });
});
