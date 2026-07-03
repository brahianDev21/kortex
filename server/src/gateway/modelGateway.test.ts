// SPDX-License-Identifier: AGPL-3.0-or-later
// The streaming tool-calling loop, capability gating, usage logging, and key safety (model-gateway
// .feature). Fully deterministic via MockProvider + the real test-DB recordUsage (SPEC §14).
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "../db.js";
import { recordUsage } from "../usageRepo.js";
import { ModelGateway } from "./modelGateway.js";
import { MockProvider } from "./mockProvider.js";
import type { ModelCapabilities, StreamEvent, ToolCall } from "./types.js";

const FULL: ModelCapabilities = { supportsTools: true, supportsStreaming: true };
const NOTOOLS: ModelCapabilities = { supportsTools: false, supportsStreaming: true };

const toolCallTurn: StreamEvent[] = [
  { type: "text", delta: "Let me check. " },
  { type: "tool_call", toolCall: { id: "c1", name: "get_weather", arguments: { city: "Paris" } } },
  { type: "usage", tokensIn: 10, tokensOut: 5, costUsd: 0.001 },
  { type: "done", finishReason: "tool_calls" },
];
const finalTurn: StreamEvent[] = [
  { type: "text", delta: "It is sunny." },
  { type: "usage", tokensIn: 8, tokensOut: 4, costUsd: 0.0008 },
  { type: "done", finishReason: "stop" },
];

const gatewayWith = (provider: MockProvider, apiKey = "sk-or-TESTKEY") =>
  new ModelGateway({
    provider,
    getApiKey: async () => apiKey,
    recordUsage,
    logger: { warn: vi.fn() },
  });

beforeEach(async () => {
  await prisma.usageRecord.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("ModelGateway.runTurn", () => {
  it("runs the streaming tool loop: executes the tool then ends on the final answer", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [toolCallTurn, finalTurn] });
    const gateway = gatewayWith(provider);
    const ran: ToolCall[] = [];
    const events: StreamEvent[] = [];

    const result = await gateway.runTurn(
      {
        model: "openai/gpt-4o",
        messages: [{ role: "user", content: "weather in Paris?" }],
        tools: [{ name: "get_weather", description: "", parameters: {} }],
        toolRunner: async (call) => {
          ran.push(call);
          return "sunny";
        },
        agentProfileId: "agent_1",
      },
      (e) => events.push(e)
    );

    expect(ran).toHaveLength(1);
    expect(ran[0]?.name).toBe("get_weather");
    expect(result.finalText).toBe("It is sunny.");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolsSkipped).toBe(false);
    // onEvent forwarded streaming deltas + the tool call
    expect(events.some((e) => e.type === "text")).toBe(true);
    expect(events.some((e) => e.type === "tool_call")).toBe(true);
    // the tool result was appended as a tool message on the second provider call
    const secondCallMsgs = provider.seenMessages[1] ?? [];
    expect(secondCallMsgs.some((m) => m.role === "tool" && m.content === "sunny")).toBe(true);
    // one UsageRecord per provider turn
    expect(await prisma.usageRecord.count()).toBe(2);
  });

  it.each([
    { supportsTools: true, caps: FULL, expectRan: 1, skipped: false },
    { supportsTools: false, caps: NOTOOLS, expectRan: 0, skipped: true },
  ])("capability flag supportsTools=$supportsTools gates the tool loop", async (tc) => {
    const provider = new MockProvider({
      capabilities: tc.caps,
      turns: tc.supportsTools ? [toolCallTurn, finalTurn] : [finalTurn],
    });
    const gateway = gatewayWith(provider);
    const ran: ToolCall[] = [];

    const result = await gateway.runTurn({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "get_weather", description: "", parameters: {} }],
      toolRunner: async (c) => {
        ran.push(c);
        return "x";
      },
    });

    expect(ran).toHaveLength(tc.expectRan);
    expect(result.toolsSkipped).toBe(tc.skipped);
    if (tc.skipped) expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("writes a usage record with model, agent, tokens and cost", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [finalTurn] });
    await gatewayWith(provider).runTurn({
      model: "openai/gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      agentProfileId: "agent_42",
    });
    const row = await prisma.usageRecord.findFirst();
    expect(row).toMatchObject({
      model: "openai/gpt-4o",
      agentProfileId: "agent_42",
      tokensIn: 8,
      tokensOut: 4,
      costUsd: 0.0008,
    });
  });

  it("interrupt: aborting between tool calls halts the loop and reports interrupted", async () => {
    // Two tool calls in one model turn; aborting inside the first tool must stop the second from running.
    const twoToolTurn: StreamEvent[] = [
      { type: "tool_call", toolCall: { id: "a", name: "t", arguments: {} } },
      { type: "tool_call", toolCall: { id: "b", name: "t", arguments: {} } },
      { type: "usage", tokensIn: 1, tokensOut: 1, costUsd: 0 },
      { type: "done", finishReason: "tool_calls" },
    ];
    const provider = new MockProvider({ capabilities: FULL, turns: [twoToolTurn, finalTurn] });
    const gateway = gatewayWith(provider);
    const controller = new AbortController();
    const ran: ToolCall[] = [];

    const result = await gateway.runTurn({
      model: "m",
      messages: [{ role: "user", content: "go" }],
      tools: [{ name: "t", description: "", parameters: {} }],
      toolRunner: async (call) => {
        ran.push(call);
        controller.abort(); // user interrupts while the first tool runs
        return "ok";
      },
      signal: controller.signal,
    });

    expect(ran).toHaveLength(1); // the second tool never started
    expect(result.interrupted).toBe(true);
    expect(provider.seenMessages).toHaveLength(1); // no second model turn was opened
    expect(await prisma.usageRecord.count()).toBe(1); // the completed model turn is still accounted for
  });

  it("interrupt: an already-aborted signal returns immediately without calling the provider", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [finalTurn] });
    const controller = new AbortController();
    controller.abort();

    const result = await gatewayWith(provider).runTurn({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
    });

    expect(result.interrupted).toBe(true);
    expect(provider.seenMessages).toHaveLength(0);
  });

  it("a turn that completes naturally reports interrupted=false", async () => {
    const provider = new MockProvider({ capabilities: FULL, turns: [finalTurn] });
    const result = await gatewayWith(provider).runTurn({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.interrupted).toBe(false);
  });

  it("uses the decrypted key but never leaks it in the result or logs", async () => {
    const KEY = "sk-or-SUPERSECRET-KEY";
    const provider = new MockProvider({ capabilities: FULL, turns: [finalTurn] });
    const warn = vi.fn();
    const gateway = new ModelGateway({
      provider,
      getApiKey: async () => KEY,
      recordUsage,
      logger: { warn },
    });

    const result = await gateway.runTurn({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(provider.seenApiKeys).toContain(KEY); // the key WAS used
    expect(JSON.stringify(result)).not.toContain(KEY); // but not returned
    for (const call of warn.mock.calls) expect(String(call[0])).not.toContain(KEY); // nor logged
  });
});
