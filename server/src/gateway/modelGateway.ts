// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ModelGateway — provider-abstracted, streaming tool-calling loop with per-model capability gating and
// per-turn usage accounting (SPEC §5.1, §6). It never touches storage or HTTP directly; everything is
// injected (provider, key source, usage sink, logger), which keeps it deterministic and mockable
// (SPEC §14). The decrypted API key flows to the provider only and is never logged or returned.
import type {
  ChatMessage,
  ModelProvider,
  StreamEvent,
  ToolCall,
  ToolDef,
  TurnResult,
  TurnUsage,
} from "./types.js";
import type { UsageInput } from "../usageRepo.js";

export interface GatewayLogger {
  warn: (message: string) => void;
}

export interface GatewayDeps {
  provider: ModelProvider;
  getApiKey: () => Promise<string>;
  recordUsage: (usage: UsageInput) => Promise<void>;
  logger: GatewayLogger;
}

export interface RunTurnParams {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  toolRunner?: (call: ToolCall) => Promise<string>;
  agentProfileId?: string | null;
  /** When aborted, the tool loop halts cleanly at the next boundary (SPEC §7.2). */
  signal?: AbortSignal;
  /** Per-turn sampling temperature override (SPEC §8.4). Null/undefined = provider default. */
  temperature?: number | null;
}

/** Safety valve so a misbehaving model can't loop forever calling tools. */
const MAX_TOOL_ITERATIONS = 8;

export class ModelGateway {
  constructor(private readonly deps: GatewayDeps) {}

  async runTurn(
    params: RunTurnParams,
    onEvent?: (e: StreamEvent) => void
  ): Promise<TurnResult> {
    const { provider, getApiKey, recordUsage, logger } = this.deps;
    const caps = provider.getCapabilities(params.model);

    const warnings: string[] = [];
    let toolsSkipped = false;
    let effectiveTools = params.tools;

    // Capability gate: if the caller wants tools but the model can't, run without them and warn.
    if (params.tools?.length && !caps.supportsTools) {
      toolsSkipped = true;
      effectiveTools = undefined;
      const warning = `Model ${params.model} does not support tool calls; running without tools.`;
      warnings.push(warning);
      logger.warn(warning);
    }

    const messages: ChatMessage[] = [...params.messages];
    const allToolCalls: ToolCall[] = [];
    const total: TurnUsage = { tokensIn: 0, tokensOut: 0, costUsd: 0 };
    let finalText = "";
    const aborted = (): boolean => params.signal?.aborted ?? false;

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      // Interrupt (SPEC §7.2): halt before opening another model turn. Apply is atomic, so there is
      // never partial document state to unwind.
      if (aborted()) {
        return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
      }

      const apiKey = await getApiKey();
      const stream = provider.streamChat({
        model: params.model,
        messages,
        tools: effectiveTools,
        apiKey,
        signal: params.signal,
        ...(params.temperature !== undefined && params.temperature !== null
          ? { temperature: params.temperature }
          : {}),
      });

      let turnText = "";
      const turnToolCalls: ToolCall[] = [];
      const turnUsage: TurnUsage = { tokensIn: 0, tokensOut: 0, costUsd: 0 };

      for await (const event of stream) {
        onEvent?.(event);
        switch (event.type) {
          case "text":
            turnText += event.delta;
            break;
          case "tool_call":
            turnToolCalls.push(event.toolCall);
            break;
          case "usage":
            turnUsage.tokensIn += event.tokensIn;
            turnUsage.tokensOut += event.tokensOut;
            turnUsage.costUsd += event.costUsd;
            break;
          case "done":
            break;
        }
        if (aborted()) break; // stop consuming the stream the moment we're interrupted
      }

      // Account for spend on every model turn (SPEC §6).
      await recordUsage({ model: params.model, agentProfileId: params.agentProfileId, ...turnUsage });
      total.tokensIn += turnUsage.tokensIn;
      total.tokensOut += turnUsage.tokensOut;
      total.costUsd += turnUsage.costUsd;

      // If the user interrupted while this model turn streamed, stop here — do not run its tools.
      if (aborted()) {
        finalText = turnText;
        return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
      }

      // Drive the tool loop only when tools are enabled, requested by the model, and runnable.
      if (turnToolCalls.length > 0 && !toolsSkipped && params.toolRunner) {
        allToolCalls.push(...turnToolCalls);
        messages.push({ role: "assistant", content: turnText, toolCalls: turnToolCalls });
        for (const call of turnToolCalls) {
          // Don't start another tool once interrupted (SPEC §7.2).
          if (aborted()) {
            finalText = turnText;
            return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
          }
          const result = await params.toolRunner(call);
          messages.push({ role: "tool", content: result, toolCallId: call.id });
        }
        continue; // let the model react to the tool results
      }

      // Final answer: no tool calls (or tools unavailable) — end the loop.
      finalText = turnText;
      return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: false, warnings };
    }

    warnings.push(`Tool loop exceeded ${MAX_TOOL_ITERATIONS} iterations; stopping.`);
    return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: false, warnings };
  }
}
