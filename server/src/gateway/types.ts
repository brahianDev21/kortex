// SPDX-License-Identifier: AGPL-3.0-or-later
// Model Gateway types (SPEC §5.1). Provider-agnostic: the same shapes describe OpenRouter and the
// mock provider used in deterministic tests (SPEC §14).

/** Per-model capability flags — stop weak models from breaking the tool loop (SPEC §5.1). */
export interface ModelCapabilities {
  supportsTools: boolean;
  supportsStreaming: boolean;
  supportsJsonMode?: boolean;
}

export type Role = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: Role;
  content: string;
  /** Present on assistant messages that requested tools. */
  toolCalls?: ToolCall[];
  /** Present on `role:"tool"` messages, linking the result back to the call. */
  toolCallId?: string;
}

/** A tool the model may call — a primitive, not a template (SPEC §7.1). */
export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Streaming events emitted by a provider during one model turn. */
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; toolCall: ToolCall }
  | { type: "usage"; tokensIn: number; tokensOut: number; costUsd: number }
  | { type: "done"; finishReason: string }
  /** A tool's result, surfaced by the gateway after `toolRunner` resolves (SPEC §7.2). */
  | { type: "tool_result"; id: string; name: string; ok: boolean; preview: string }
  /** The gateway swapped to a fallback model mid-turn (e.g. primary errored). */
  | { type: "model_fallback"; from: string; to: string; reason: string };

export interface StreamChatParams {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  apiKey: string;
  /** Aborts the in-flight request when the user interrupts the turn (SPEC §7.2). */
  signal?: AbortSignal;
  /** Per-turn sampling temperature override (SPEC §8.4). Null/undefined = provider default. */
  temperature?: number | null;
}

/** The provider abstraction — the seam that is mocked in tests. */
export interface ModelProvider {
  getCapabilities(model: string): ModelCapabilities;
  streamChat(params: StreamChatParams): AsyncIterable<StreamEvent>;
}

export interface TurnUsage {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface TurnResult {
  finalText: string;
  toolCalls: ToolCall[];
  usage: TurnUsage;
  /** True when tools were requested but the model can't use them (capability gate). */
  toolsSkipped: boolean;
  /** True when the turn was halted by an interrupt before it completed naturally (SPEC §7.2). */
  interrupted: boolean;
  warnings: string[];
}
