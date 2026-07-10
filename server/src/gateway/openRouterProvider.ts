// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Real ModelProvider backed by OpenRouter's chat-completions API (SPEC §5.1). The streaming/tool
// wire format is decoded by the pure `OpenRouterSSEDecoder` (unit-tested); the live network call is a
// manual smoke test and is kept out of CI, which uses MockProvider instead (SPEC §14). The API key is
// used only in the Authorization header and is never logged.
import type {
  ModelProvider,
  ModelCapabilities,
  StreamChatParams,
  StreamEvent,
  ChatMessage,
  ToolDef,
} from "./types.js";
import { OpenRouterSSEDecoder } from "./sse.js";
import { resolveCapabilities } from "./capabilities.js";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
/** No bytes for this long on an open stream means the provider connection stalled — abort it. */
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;

export interface OpenRouterOptions {
  baseUrl?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to 45s. Aborts a stalled read with no data in this window. */
  idleTimeoutMs?: number;
}

export class OpenRouterProvider implements ModelProvider {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly idleTimeoutMs: number;

  constructor(opts: OpenRouterOptions = {}) {
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  }

  getCapabilities(model: string): ModelCapabilities {
    return resolveCapabilities(model);
  }

  async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
    const body = {
      model: params.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: params.messages.map(toWireMessage),
      ...(params.tools?.length ? { tools: params.tools.map(toWireTool) } : {}),
      ...(params.temperature !== undefined && params.temperature !== null
        ? { temperature: params.temperature }
        : {}),
    };

    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`OpenRouter request failed with status ${res.status}`);
    }

    const decoder = new OpenRouterSSEDecoder();
    const reader = res.body.getReader();
    const textDecoder = new TextDecoder();
    for (;;) {
      // A per-read (not per-request) timeout, so a slow-but-steady stream never trips it — only a
      // genuine stall does. Without this, a stuck reader.read() hangs the turn forever with no error
      // ever reaching the client (server.ts's catch only fires on a REJECTED promise).
      const { done, value } = await this.readWithTimeout(reader);
      if (done) break;
      for (const event of decoder.feed(textDecoder.decode(value, { stream: true }))) yield event;
    }
    for (const event of decoder.end()) yield event;
  }

  private async readWithTimeout(
    reader: ReadableStreamDefaultReader<Uint8Array>
  ): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject BEFORE cancelling: `reader.cancel()` resolves any pending `read()` with `{done: true}`
        // as a side effect, which would otherwise win the race and make this look like a clean end of
        // stream instead of a stall.
        const err = new Error(`OpenRouter stream stalled (no data for ${this.idleTimeoutMs}ms)`);
        reject(err);
        reader.cancel(err).catch(() => {});
      }, this.idleTimeoutMs);
    });
    try {
      return await Promise.race([reader.read(), timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }
}

function toWireMessage(m: ChatMessage): Record<string, unknown> {
  const wire: Record<string, unknown> = { role: m.role, content: m.content };
  if (m.toolCalls?.length) {
    wire.tool_calls = m.toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    }));
  }
  if (m.toolCallId) wire.tool_call_id = m.toolCallId;
  return wire;
}

function toWireTool(t: ToolDef): Record<string, unknown> {
  return {
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  };
}
