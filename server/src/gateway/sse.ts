// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Stateful decoder for OpenRouter's SSE stream → gateway StreamEvents. OpenRouter emits `data: {json}`
// lines (chat.completion.chunk) and a terminal `data: [DONE]`. Tool calls stream as fragments keyed by
// index (name + partial JSON arguments), so we accumulate them and emit a complete `tool_call` when the
// model signals `finish_reason:"tool_calls"` (or at end). Usage arrives in a trailing chunk.
import type { StreamEvent } from "./types.js";

interface ToolAcc {
  id?: string;
  name?: string;
  args: string;
}

export class OpenRouterSSEDecoder {
  private buffer = "";
  private readonly toolAcc = new Map<number, ToolAcc>();
  private pendingUsage?: { tokensIn: number; tokensOut: number; costUsd: number };
  private toolsEmitted = false;
  private doneEmitted = false;

  /** Feed a chunk of raw SSE text; returns any events completed by it. */
  feed(text: string): StreamEvent[] {
    this.buffer += text;
    const events: StreamEvent[] = [];
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      this.handleLine(line, events);
    }
    return events;
  }

  /** Flush any buffered final line and ensure a terminal `done` is emitted. */
  end(): StreamEvent[] {
    const events: StreamEvent[] = [];
    const line = this.buffer.trim();
    this.buffer = "";
    if (line) this.handleLine(line, events);
    events.push(...this.finalize());
    return events;
  }

  private handleLine(line: string, events: StreamEvent[]): void {
    if (!line.startsWith("data:")) return;
    const payload = line.slice("data:".length).trim();
    if (payload === "[DONE]") {
      events.push(...this.finalize());
      return;
    }
    let chunk: OpenRouterChunk;
    try {
      chunk = JSON.parse(payload) as OpenRouterChunk;
    } catch {
      return; // ignore keep-alives / malformed lines
    }
    const choice = chunk.choices?.[0];
    const delta = choice?.delta;

    if (delta?.content) events.push({ type: "text", delta: delta.content });

    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const i = tc.index ?? 0;
        const acc = this.toolAcc.get(i) ?? { args: "" };
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name = tc.function.name;
        if (tc.function?.arguments) acc.args += tc.function.arguments;
        this.toolAcc.set(i, acc);
      }
    }

    if (chunk.usage) {
      this.pendingUsage = {
        tokensIn: chunk.usage.prompt_tokens ?? 0,
        tokensOut: chunk.usage.completion_tokens ?? 0,
        costUsd: chunk.usage.cost ?? 0,
      };
    }

    if (choice?.finish_reason === "tool_calls") events.push(...this.emitTools());
  }

  private emitTools(): StreamEvent[] {
    if (this.toolsEmitted) return [];
    this.toolsEmitted = true;
    return [...this.toolAcc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, acc]) => {
        let args: Record<string, unknown> = {};
        try {
          args = acc.args ? (JSON.parse(acc.args) as Record<string, unknown>) : {};
        } catch {
          args = {};
        }
        return { type: "tool_call", toolCall: { id: acc.id ?? "", name: acc.name ?? "", arguments: args } };
      });
  }

  private finalize(): StreamEvent[] {
    const out: StreamEvent[] = [...this.emitTools()];
    if (this.pendingUsage) {
      out.push({ type: "usage", ...this.pendingUsage });
      this.pendingUsage = undefined;
    }
    if (!this.doneEmitted) {
      this.doneEmitted = true;
      out.push({ type: "done", finishReason: "stop" });
    }
    return out;
  }
}

/** Decode a complete SSE payload in one call (used by tests). */
export function decodeAll(raw: string): StreamEvent[] {
  const decoder = new OpenRouterSSEDecoder();
  return [...decoder.feed(raw), ...decoder.end()];
}

interface OpenRouterChunk {
  choices?: Array<{
    delta?: {
      content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}
