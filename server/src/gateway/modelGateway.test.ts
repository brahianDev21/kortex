// SPDX-License-Identifier: AGPL-3.0-or-later
// The streaming tool-calling loop, capability gating, usage logging, and key safety (model-gateway
// .feature). Fully deterministic via MockProvider + the real test-DB recordUsage (SPEC §14).
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "../db.js";
import { recordUsage } from "../usageRepo.js";
import { ModelGateway } from "./modelGateway.js";
import { MockProvider } from "./mockProvider.js";
import { ProviderError } from "./openRouterProvider.js";
import type { ModelCapabilities, ModelProvider, StreamEvent, ToolCall } from "./types.js";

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

  it("loop exhaustion surfaces a warning and stops cleanly (no throw)", async () => {
    // 17 tool-call turns ⇒ the loop hits MAX_TOOL_ITERATIONS (16) and bails with a warning, not an
    // exception. The orchestrator substitutes the warning into the visible reply.
    const loopingTurn: StreamEvent[] = [
      { type: "tool_call", toolCall: { id: "l", name: "t", arguments: {} } },
      { type: "usage", tokensIn: 1, tokensOut: 1, costUsd: 0 },
      { type: "done", finishReason: "tool_calls" },
    ];
    const provider = new MockProvider({
      capabilities: FULL,
      turns: Array.from({ length: 17 }, () => loopingTurn),
    });
    const warn = vi.fn();
    const gateway = new ModelGateway({
      provider,
      getApiKey: async () => "k",
      recordUsage,
      logger: { warn },
    });

    const result = await gateway.runTurn({
      model: "m",
      messages: [{ role: "user", content: "go" }],
      tools: [{ name: "t", description: "", parameters: {} }],
      toolRunner: async () => "ok",
    });

    expect(result.warnings.some((w) => /exceeded \d+ iterations/.test(w))).toBe(true);
    expect(result.interrupted).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("wall-clock timeout REJECTS the turn (distinct from a user interrupt)", async () => {
    // A provider that hangs until its `signal` aborts, then ends without yielding. We intercept the
    // 180_000ms wall-clock cap by stubbing setTimeout: the gateway registers its timer with that
    // exact delay, so we capture the callback and run it synchronously — that fires the timeout,
    // aborts the internal signal, the provider ends, and the gateway throws.
    const realSetTimeout = globalThis.setTimeout;
    const holder: { fn: (() => void) | null } = { fn: null };
    globalThis.setTimeout = ((cb: () => void, ms: number) => {
      if (ms === 180_000) {
        holder.fn = cb;
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(cb, ms);
    }) as unknown as typeof setTimeout;
    try {
      const hangingProvider = {
        getCapabilities: () => FULL,
        async *streamChat(params: { signal?: AbortSignal }) {
          // Wait until the signal is aborted, then end. Mirrors how a real provider should honor
          // the timeout/abort signal so the gateway can observe the timeout and throw.
          await new Promise<void>((resolve) => {
            if (params.signal?.aborted) return resolve();
            params.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      };
      const gateway = new ModelGateway({
        provider: hangingProvider,
        getApiKey: async () => "k",
        recordUsage,
        logger: { warn: () => {} },
      });
      const promise = gateway.runTurn({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      });
      // Let the runTurn reach its setTimeout registration.
      await new Promise((r) => realSetTimeout(r, 0));
      // Fire the captured 180s wall-clock cap — this aborts the internal signal.
      if (holder.fn) holder.fn();
      await expect(promise).rejects.toThrow(/wall-clock/);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  it("emits a tool_result event for every tool call with the correct ok flag and a preview", async () => {
    const events: StreamEvent[] = [];
    const provider = new MockProvider({
      capabilities: FULL,
      turns: [
        [
          { type: "tool_call", toolCall: { id: "ok1", name: "create_table", arguments: {} } },
          { type: "tool_call", toolCall: { id: "bad1", name: "create_table", arguments: {} } },
          { type: "usage", tokensIn: 1, tokensOut: 1, costUsd: 0 },
          { type: "done", finishReason: "tool_calls" },
        ],
        finalTurn,
      ],
    });
    const gateway = gatewayWith(provider);
    const result = await gateway.runTurn(
      {
        model: "m",
        messages: [{ role: "user", content: "build" }],
        tools: [{ name: "create_table", description: "", parameters: {} }],
        toolRunner: async (call) => (call.id === "ok1" ? "ok" : "Error: missing rows argument"),
      },
      (e) => events.push(e)
    );

    const toolResults = events.filter((e) => e.type === "tool_result");
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0]).toMatchObject({ type: "tool_result", id: "ok1", name: "create_table", ok: true });
    expect((toolResults[0] as { preview: string }).preview).toBe("ok");
    expect(toolResults[1]).toMatchObject({ type: "tool_result", id: "bad1", name: "create_table", ok: false });
    expect((toolResults[1] as { preview: string }).preview).toContain("Error");
    expect(result.warnings).toEqual([]);
  });

  describe("model fallback (§5.1: workspace-level backup model)", () => {
    it("engages on a 429, emits a single model_fallback, and records usage against the fallback", async () => {
      // The provider throws a 429 on its streamChat call; the gateway must catch, emit
      // model_fallback, switch to the backup, drive the full turn against the backup.
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat(params) {
          call += 1;
          if (call === 1) {
            return (async function* () {
              throw new ProviderError("OpenRouter request failed with status 429: rate limit", 429);
            })();
          }
          // Backup answers fully.
          return (async function* () {
            yield { type: "text", delta: "from backup" } as StreamEvent;
            yield { type: "usage", tokensIn: 7, tokensOut: 3, costUsd: 0.0007 } as StreamEvent;
            yield { type: "done", finishReason: "stop" } as StreamEvent;
          })();
        },
      };
      const events: StreamEvent[] = [];
      const result = await new ModelGateway({
        provider,
        getApiKey: async () => "k",
        recordUsage,
        logger: { warn: () => {} },
      }).runTurn(
        {
          model: "primary",
          fallbackModel: "backup",
          messages: [{ role: "user", content: "hi" }],
        },
        (e) => events.push(e)
      );

      const fallbacks = events.filter((e) => e.type === "model_fallback");
      expect(fallbacks).toHaveLength(1);
      expect(fallbacks[0]).toMatchObject({ from: "primary", to: "backup" });
      expect((fallbacks[0] as { reason: string }).reason).toMatch(/429/);
      expect(call).toBe(2);
      expect(result.finalText).toBe("from backup");
      // Usage attributed to the model that actually ran (the backup), not the requested primary.
      const row = await prisma.usageRecord.findFirst();
      expect(row?.model).toBe("backup");
    });

    it("engages on a 5xx", async () => {
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          if (call === 1) throw new ProviderError("OpenRouter request failed with status 503", 503);
          return (async function* () {
            yield { type: "text", delta: "ok" } as StreamEvent;
            yield { type: "done", finishReason: "stop" } as StreamEvent;
          })();
        },
      };
      const events: StreamEvent[] = [];
      const result = await new ModelGateway({
        provider,
        getApiKey: async () => "k",
        recordUsage,
        logger: { warn: () => {} },
      }).runTurn(
        {
          model: "primary",
          fallbackModel: "backup",
          messages: [{ role: "user", content: "hi" }],
        },
        (e) => events.push(e)
      );
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(1);
      expect(result.finalText).toBe("ok");
    });

    it("engages on a no-status network/stall error (no `status` field)", async () => {
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          if (call === 1) throw new ProviderError("ECONNRESET — no status, transport failure");
          return (async function* () {
            yield { type: "text", delta: "after stall" } as StreamEvent;
            yield { type: "done", finishReason: "stop" } as StreamEvent;
          })();
        },
      };
      const events: StreamEvent[] = [];
      const result = await new ModelGateway({
        provider,
        getApiKey: async () => "k",
        recordUsage,
        logger: { warn: () => {} },
      }).runTurn(
        {
          model: "primary",
          fallbackModel: "backup",
          messages: [{ role: "user", content: "hi" }],
        },
        (e) => events.push(e)
      );
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(1);
      expect((events.find((e) => e.type === "model_fallback") as { reason: string }).reason).toMatch(
        /ECONNRESET/
      );
      expect(result.finalText).toBe("after stall");
    });

    it("does NOT engage on a 400 (bad request — backup would fail identically)", async () => {
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          throw new ProviderError("OpenRouter request failed with status 400: bad schema", 400);
        },
      };
      const events: StreamEvent[] = [];
      await expect(
        new ModelGateway({
          provider,
          getApiKey: async () => "k",
          recordUsage,
          logger: { warn: () => {} },
        }).runTurn(
          {
            model: "primary",
            fallbackModel: "backup",
            messages: [{ role: "user", content: "hi" }],
          },
          (e) => events.push(e)
        )
      ).rejects.toThrow(/400/);
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(0);
      expect(call).toBe(1);
    });

    it("does NOT engage on a 401 (bad key — fix it, don't burn fallback budget)", async () => {
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          throw new ProviderError("OpenRouter request failed with status 401: unauthorized", 401);
        },
      };
      const events: StreamEvent[] = [];
      await expect(
        new ModelGateway({
          provider,
          getApiKey: async () => "k",
          recordUsage,
          logger: { warn: () => {} },
        }).runTurn(
          {
            model: "primary",
            fallbackModel: "backup",
            messages: [{ role: "user", content: "hi" }],
          },
          (e) => events.push(e)
        )
      ).rejects.toThrow(/401/);
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(0);
    });

    it("propagates when the fallback is not configured (no swap possible)", async () => {
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          throw new ProviderError("OpenRouter request failed with status 429", 429);
        },
      };
      const events: StreamEvent[] = [];
      await expect(
        new ModelGateway({
          provider,
          getApiKey: async () => "k",
          recordUsage,
          logger: { warn: () => {} },
        }).runTurn(
          {
            model: "primary",
            // no fallbackModel — the throw is the user-visible reality
            messages: [{ role: "user", content: "hi" }],
          },
          (e) => events.push(e)
        )
      ).rejects.toThrow(/429/);
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(0);
    });

    it("model_fallback is emitted exactly once per turn (a second failure propagates)", async () => {
      // Both the primary and the fallback itself throw — the gateway must swap ONCE then propagate,
      // not enter a fallback loop. Bounded retries prevent the same outage from being amplified into
      // a spend spike.
      let call = 0;
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          call += 1;
          throw new ProviderError("OpenRouter request failed with status 503: service unavailable", 503);
        },
      };
      const events: StreamEvent[] = [];
      await expect(
        new ModelGateway({
          provider,
          getApiKey: async () => "k",
          recordUsage,
          logger: { warn: () => {} },
        }).runTurn(
          {
            model: "primary",
            fallbackModel: "backup",
            messages: [{ role: "user", content: "hi" }],
          },
          (e) => events.push(e)
        )
      ).rejects.toThrow(/503/);
      expect(events.filter((e) => e.type === "model_fallback")).toHaveLength(1);
      expect(call).toBe(2);
    });

    it("attaches usage to the fallback model when the fallback completes the whole turn", async () => {
      // After a swap, the user's full chat cost must account against the model that actually ran.
      const provider: ModelProvider = {
        getCapabilities: () => FULL,
        streamChat() {
          return (async function* () {
            yield { type: "text", delta: "done" } as StreamEvent;
            yield { type: "usage", tokensIn: 11, tokensOut: 22, costUsd: 0.0033 } as StreamEvent;
            yield { type: "done", finishReason: "stop" } as StreamEvent;
          })();
        },
      };
      await new ModelGateway({
        provider,
        getApiKey: async () => "k",
        recordUsage,
        logger: { warn: () => {} },
      }).runTurn({
        model: "openai/gpt-4o",
        fallbackModel: "anthropic/claude-sonnet-5",
        messages: [{ role: "user", content: "hi" }],
        agentProfileId: "agent_x",
      });
      const row = await prisma.usageRecord.findFirst();
      expect(row).toMatchObject({
        model: "openai/gpt-4o",
        agentProfileId: "agent_x",
        tokensIn: 11,
        tokensOut: 22,
        costUsd: 0.0033,
      });
    });
  });
});
