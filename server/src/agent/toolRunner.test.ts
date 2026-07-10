// SPDX-License-Identifier: AGPL-3.0-or-later
// End-to-end Milestone-0 path, fully deterministic (SPEC §7.2, §14): a mocked model drives the
// ModelGateway tool loop, which routes tool calls through the EditController. Proves the
// discover-before-edit guardrail forces a read, the edit then applies transactionally with one
// PageRevision, and usage is logged — with no live model.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "../db.js";
import { createPage, getPage, getPageContent } from "../pageRepo.js";
import { EditController } from "./editController.js";
import { makeToolRunner, editingTools } from "./toolRunner.js";
import { ModelGateway } from "../gateway/modelGateway.js";
import { MockProvider } from "../gateway/mockProvider.js";
import { recordUsage } from "../usageRepo.js";
import { findBlock } from "../doc/document.js";
import type { StreamEvent, ToolCall } from "../gateway/types.js";
import type { Doc } from "../doc/types.js";

const fixture = (): Doc => [
  { id: "b_02", type: "h2", text: "House" },
  { id: "b_04", type: "paragraph", text: "Rent is the largest monthly cost" },
];

const toolCallTurn = (call: ToolCall): StreamEvent[] => [
  { type: "tool_call", toolCall: call },
  { type: "usage", tokensIn: 10, tokensOut: 4, costUsd: 0.0002 },
  { type: "done", finishReason: "tool_calls" },
];

beforeEach(async () => {
  await prisma.pageRevision.deleteMany();
  await prisma.page.deleteMany();
  await prisma.usageRecord.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("agent edit loop through the gateway (Milestone 0 go/no-go)", () => {
  it("rejects an unread edit, forces a read, then applies transactionally", async () => {
    const page = await createPage({ title: "Expenses", content: fixture() });
    const ctrl = new EditController({ agentProfileId: "finance" });
    await ctrl.load(page.id);
    ctrl.beginTurn();

    // The model: tries to edit before reading (rejected) → reads → edits → final answer.
    const provider = new MockProvider({
      capabilities: { supportsTools: true, supportsStreaming: true },
      turns: [
        toolCallTurn({
          id: "t1",
          name: "apply_edits",
          arguments: { ops: [{ kind: "update_block", id: "b_04", patch: { text: "edited" } }] },
        }),
        toolCallTurn({ id: "t2", name: "read_block", arguments: { id: "b_04" } }),
        toolCallTurn({
          id: "t3",
          name: "apply_edits",
          arguments: {
            ops: [{ kind: "update_block", id: "b_04", patch: { text: "edited" } }],
            summary: "update rent note",
          },
        }),
        [
          { type: "text", delta: "Updated." },
          { type: "usage", tokensIn: 6, tokensOut: 3, costUsd: 0.0001 },
          { type: "done", finishReason: "stop" },
        ],
      ],
    });

    const outputs: string[] = [];
    const base = makeToolRunner(ctrl, page.id);
    const gateway = new ModelGateway({
      provider,
      getApiKey: async () => "sk-or-KEY",
      recordUsage,
      logger: { warn: () => {} },
    });

    const result = await gateway.runTurn({
      model: "openai/gpt-4o",
      messages: [{ role: "user", content: "update the rent note" }],
      tools: editingTools,
      toolRunner: async (call) => {
        const r = await base(call);
        outputs.push(r);
        return r;
      },
      agentProfileId: "finance",
    });

    // guardrail fired first, then the edit succeeded
    expect(outputs[0]).toMatch(/read_block/i);
    expect(outputs).toContain("ok");
    expect(result.finalText).toBe("Updated.");

    // exactly one revision (only the successful batch), edit persisted, usage logged per turn
    expect(findBlock((await getPageContent(page.id))!, "b_04")?.text).toBe("edited");
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(1);
    const rev = await prisma.pageRevision.findFirst({ where: { pageId: page.id } });
    expect(rev?.author).toBe("agent");
    expect(await prisma.usageRecord.count()).toBe(4);
  });
});

describe("create_table schema: anchorId is optional and coerces correctly", () => {
  // Helper: invoke the tool runner with a single create_table call and capture what the controller
  // received. We spy on `applyBatch` so the test verifies the SHAPE of the op sent down the wire, not
  // only the side effect.
  const captureOp = async (
    args: Record<string, unknown>
  ): Promise<unknown> => {
    const page = await createPage({ title: "Empty", content: [] });
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const spy = vi.spyOn(ctrl, "applyBatch");
    const run = makeToolRunner(ctrl, page.id);
    const out = await run({
      id: "tt",
      name: "create_table",
      arguments: args,
    } as ToolCall);
    expect(spy).toHaveBeenCalledTimes(1);
    const sent = spy.mock.calls[0]?.[1] as unknown[];
    return { sent, out };
  };

  it("omitted anchorId becomes null (NOT the string 'undefined') and appends to an empty page", async () => {
    const { sent, out } = (await captureOp({
      blockId: "t1",
      // anchorId intentionally absent
      position: "after",
      columns: [{ id: "c1", name: "A" }],
      rows: [],
    })) as { sent: unknown[]; out: string };
    const op = sent[0] as { kind: string; anchorId: string | null; position: string; blockId: string };
    expect(op.kind).toBe("create_table");
    expect(op.anchorId).toBeNull(); // not "undefined", not "" — null is the sentinel
    expect(op.position).toBe("after");
    expect(op.blockId).toBe("t1");
    // The runner replied with the new table id.
    expect(out).toContain('"tableId":"t1"');
  });

  it("explicit anchorId is forwarded as a real string", async () => {
    const { sent } = (await captureOp({
      blockId: "t2",
      anchorId: "b_02",
      position: "after",
      columns: [{ id: "c1", name: "A" }],
      rows: [],
    })) as { sent: unknown[] };
    const op = sent[0] as { anchorId: string };
    expect(op.anchorId).toBe("b_02");
  });

  it("missing position defaults to 'after' (root append)", async () => {
    const { sent } = (await captureOp({
      blockId: "t3",
      anchorId: null,
      // position intentionally absent
      columns: [{ id: "c1", name: "A" }],
      rows: [],
    })) as { sent: unknown[] };
    const op = sent[0] as { position: string };
    expect(op.position).toBe("after");
  });
});

describe("set_icon: page-row mutation, no PageRevision", () => {
  it("updates Page.icon and writes zero revisions", async () => {
    const page = await createPage({ title: "P", content: [] });
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    const out = await run({ id: "i1", name: "set_icon", arguments: { icon: "💡" } } as ToolCall);

    expect(out).toContain('"icon":"💡"');
    expect((await getPage(page.id))?.icon).toBe("💡");
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });

  it("rejects an empty / non-string icon with an Error string and writes nothing", async () => {
    const page = await createPage({ title: "P", content: [] });
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    for (const bad of ["", null, 42, undefined]) {
      const out = await run({ id: "i1", name: "set_icon", arguments: { icon: bad } } as ToolCall);
      expect(out).toMatch(/^Error: /);
    }
    expect((await getPage(page.id))?.icon).toBeNull();
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });
});

describe("link_pages: transactional pageLink insert + guardrails", () => {
  it("rejects a non-existent target page with an Error string and writes NO revision", async () => {
    const src = await createPage({ title: "Source", content: [] });
    const ctrl = new EditController();
    await ctrl.load(src.id);
    const run = makeToolRunner(ctrl, src.id);

    const out = await run({
      id: "lp1",
      name: "link_pages",
      arguments: { targetPageId: "no-such-page" },
    } as ToolCall);

    expect(out).toMatch(/^Error: link_pages: page "no-such-page" not found/);
    expect(await getPageContent(src.id)).toEqual([]);
    expect(await prisma.pageRevision.count({ where: { pageId: src.id } })).toBe(0);
  });

  it("against a valid target inserts exactly one pageLink block and writes exactly one revision", async () => {
    const src = await createPage({ title: "Source", content: fixture() });
    const target = await createPage({ title: "Target", content: [] });
    const ctrl = new EditController({ agentProfileId: "finance" });
    await ctrl.load(src.id);
    ctrl.beginTurn();
    const run = makeToolRunner(ctrl, src.id);

    const out = await run({
      id: "lp1",
      name: "link_pages",
      arguments: { targetPageId: target.id },
    } as ToolCall);

    expect(out).toContain(`"targetPageId":"${target.id}"`);
    const next = (await getPageContent(src.id))!;
    // Exactly one block was added (the two fixture blocks + the link).
    expect(next).toHaveLength(fixture().length + 1);
    const link = next.find((b) => b.type === "pageLink");
    expect(link).toBeDefined();
    expect(link?.id).toBe(`${target.id}__link`);
    expect(link?.text).toBe("Target");
    expect(link?.props).toMatchObject({ pageId: target.id, title: "Target" });
    // Atomic transaction: exactly one PageRevision written for this page.
    expect(await prisma.pageRevision.count({ where: { pageId: src.id } })).toBe(1);
  });

  it("rejects a non-existent non-null anchorId (no revision written)", async () => {
    // The pageLink block is brand new (no read required), but the anchor must still exist — the
    // discover/anchor guardrail protects the rest of the document from a typo'd id.
    const src = await createPage({ title: "Source", content: fixture() });
    const target = await createPage({ title: "Target", content: [] });
    const ctrl = new EditController();
    await ctrl.load(src.id);
    const run = makeToolRunner(ctrl, src.id);

    const out = await run({
      id: "lp1",
      name: "link_pages",
      arguments: { targetPageId: target.id, anchorId: "no-such-anchor", position: "after" },
    } as ToolCall);

    expect(out).toMatch(/^Error: anchor block "no-such-anchor" not found/);
    // Nothing persisted — transaction rejection rolled back the whole batch.
    expect(await getPageContent(src.id)).toEqual(fixture());
    expect(await prisma.pageRevision.count({ where: { pageId: src.id } })).toBe(0);
  });
});

describe("query_table: read-only filter over a structured table", () => {
  // Fixture: a two-column table on a page. Used by every query_table test below.
  const tablePage = async () => {
    return await createPage({
      title: "Bills",
      content: [
        {
          id: "t_bills",
          type: "table",
          props: {
            columns: [
              { id: "c_name", name: "Name" },
              { id: "c_amount", name: "Amount" },
            ],
            rows: [
              { id: "r1", cells: { c_name: "Rent", c_amount: "1200" } },
              { id: "r2", cells: { c_name: "Electricity", c_amount: "85" } },
              { id: "r3", cells: { c_name: "Internet", c_amount: "60" } },
              { id: "r4", cells: { c_name: "Renter's insurance", c_amount: "15" } },
            ],
          },
        },
      ],
    });
  };

  it("returns all rows when no filter is provided", async () => {
    const page = await tablePage();
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    const out = await run({
      id: "q1",
      name: "query_table",
      arguments: { tableId: "t_bills" },
    } as ToolCall);

    const parsed = JSON.parse(out) as { columns: unknown[]; rows: { id: string }[] };
    expect(parsed.columns).toHaveLength(2);
    expect(parsed.rows.map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4"]);
    // Read-only — no revision written.
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });

  it("filters by equals (case-insensitive)", async () => {
    const page = await tablePage();
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    const out = await run({
      id: "q2",
      name: "query_table",
      arguments: {
        tableId: "t_bills",
        filter: { columnId: "c_name", op: "equals", value: "RENT" },
      },
    } as ToolCall);

    const parsed = JSON.parse(out) as { rows: { id: string }[] };
    expect(parsed.rows.map((r) => r.id)).toEqual(["r1"]);
  });

  it("filters by contains (case-insensitive substring)", async () => {
    const page = await tablePage();
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    const out = await run({
      id: "q3",
      name: "query_table",
      arguments: {
        tableId: "t_bills",
        filter: { columnId: "c_name", op: "contains", value: "ren" },
      },
    } as ToolCall);

    const parsed = JSON.parse(out) as { rows: { id: string }[] };
    // "Rent" and "Renter's insurance" both contain "ren".
    expect(parsed.rows.map((r) => r.id).sort()).toEqual(["r1", "r4"]);
  });

  it("returns an Error string for a missing table block and writes no revision", async () => {
    const page = await tablePage();
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    const out = await run({
      id: "q4",
      name: "query_table",
      arguments: { tableId: "no_such_table" },
    } as ToolCall);

    expect(out).toMatch(/^Error: query_table: block "no_such_table" not found/);
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });

  it("returns an Error string when the target block is not a table", async () => {
    const page = await createPage({ title: "Mixed", content: fixture() });
    const ctrl = new EditController();
    await ctrl.load(page.id);
    const run = makeToolRunner(ctrl, page.id);

    // `b_02` is an h2 heading in the fixture — not a table.
    const out = await run({
      id: "q5",
      name: "query_table",
      arguments: { tableId: "b_02" },
    } as ToolCall);

    expect(out).toMatch(/^Error: query_table: block "b_02" is not a table/);
    expect(await prisma.pageRevision.count({ where: { pageId: page.id } })).toBe(0);
  });
});

describe("least privilege at call time: set_icon / link_pages are NOT in the ephemeral grant", () => {
  // Mirrors the orchestrator's least-privilege gate (runPageAgentTurn): an agent without the tool in its
  // `allowed` Set must have the call rejected before dispatch. The harness reproduces the same gate so we
  // can assert it without spinning up the full orchestrator path.
  it("rejects set_icon / link_pages when the agent's allowedTools omits them", async () => {
    const src = await createPage({ title: "Source", content: [] });
    const target = await createPage({ title: "Target", content: [] });
    const ctrl = new EditController();
    await ctrl.load(src.id);
    const run = makeToolRunner(ctrl, src.id);

    // Ephemeral profile grants only the SPEC-default triplet (orchestrator.ts).
    const allowed = new Set(["read_block", "apply_edits", "create_subpage"]);
    const gate = async (call: ToolCall): Promise<string> =>
      allowed.has(call.name) ? run(call) : `Error: tool "${call.name}" is not in this agent's allowedTools.`;

    const iconOut = await gate({ id: "g1", name: "set_icon", arguments: { icon: "💡" } } as ToolCall);
    const linkOut = await gate({
      id: "g2",
      name: "link_pages",
      arguments: { targetPageId: target.id },
    } as ToolCall);

    expect(iconOut).toMatch(/not in this agent's allowedTools/);
    expect(linkOut).toMatch(/not in this agent's allowedTools/);
    // Neither tool ran — page is unchanged, no revision.
    expect((await getPage(src.id))?.icon).toBeNull();
    expect(await getPageContent(src.id)).toEqual([]);
    expect(await prisma.pageRevision.count({ where: { pageId: src.id } })).toBe(0);
  });
});
