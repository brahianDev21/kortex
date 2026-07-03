// SPDX-License-Identifier: AGPL-3.0-or-later
// Deterministic unit test for the OpenRouter SSE decoder — the pure part of the live provider that CI
// can exercise without a network call (SPEC §14). Covers text deltas, a tool call split across chunks,
// streamed usage, and [DONE].
import { describe, it, expect } from "vitest";
import { OpenRouterSSEDecoder, decodeAll } from "./sse.js";
import type { StreamEvent } from "./types.js";

const CANNED = [
  `data: {"choices":[{"delta":{"content":"Hello"}}]}`,
  `data: {"choices":[{"delta":{"content":" world"}}]}`,
  `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}`,
  `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Paris\\"}"}}]},"finish_reason":"tool_calls"}]}`,
  `data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"cost":0.001},"choices":[{"delta":{}}]}`,
  `data: [DONE]`,
  ``,
].join("\n\n");

describe("OpenRouter SSE decoder", () => {
  it("decodes text, an accumulated tool call, usage and done", () => {
    const events = decodeAll(CANNED);

    const texts = events.filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text");
    expect(texts.map((t) => t.delta).join("")).toBe("Hello world");

    const toolCalls = events.filter(
      (e): e is Extract<StreamEvent, { type: "tool_call" }> => e.type === "tool_call"
    );
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]?.toolCall).toEqual({
      id: "call_1",
      name: "get_weather",
      arguments: { city: "Paris" },
    });

    const usage = events.find((e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage");
    expect(usage).toMatchObject({ tokensIn: 10, tokensOut: 5, costUsd: 0.001 });

    expect(events.filter((e) => e.type === "done")).toHaveLength(1);
  });

  it("handles chunk boundaries that split an SSE line", () => {
    const decoder = new OpenRouterSSEDecoder();
    const out: StreamEvent[] = [];
    out.push(...decoder.feed(`data: {"choices":[{"delta":{"content":"Hel`));
    out.push(...decoder.feed(`lo"}}]}\n\ndata: [DONE]\n\n`));
    out.push(...decoder.end());
    const text = out
      .filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text")
      .map((t) => t.delta)
      .join("");
    expect(text).toBe("Hello");
  });
});
