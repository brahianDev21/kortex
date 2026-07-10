// SPDX-License-Identifier: AGPL-3.0-or-later
// End-to-end Milestone-0 path, fully deterministic (SPEC §7.2, §14): a mocked model drives the
// ModelGateway tool loop, which routes tool calls through the EditController. Proves the
// discover-before-edit guardrail forces a read, the edit then applies transactionally with one
// PageRevision, and usage is logged — with no live model.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "../db.js";
import { createPage, getPageContent } from "../pageRepo.js";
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
