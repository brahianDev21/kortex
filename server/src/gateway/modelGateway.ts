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
  /**
   * Optional backup model swapped to mid-turn when the primary errors retryably. When set, the
   * gateway emits a `model_fallback` event and stickily switches `activeModel` for the rest of
   * the turn (only ONE switch per turn — a third failure propagates to the caller).
   */
  fallbackModel?: string | null;
}

/** Safety valve so a misbehaving model can't loop forever calling tools. */
const MAX_TOOL_ITERATIONS = 16;

/**
 * Decide whether a thrown error from the provider is recoverable by switching to a fallback model.
 *
 * - **No `status`** (network / DNS / TCP / read-stall / idle-timeout) → the host unreachable; the
 *   backup may be on a different host, so retry.
 * - **`status` in {408, 429, 404}** → timeout / rate-limited / model-not-found: provider-side or
 *   transient; the backup with its own quota is worth a try.
 * - **5xx** → server error on the provider side; retry on a different model.
 * - **400 / 401 / 402** → bad request, bad key, no credits — these would fail identically on the
 *   backup, so propagating is correct (the user needs to fix the input, not burn fallback budget).
 *
 * Anything that doesn't carry a `status` is treated as a transport failure (the conservative
 * choice — better to retry than to drop a user message on a flaky network).
 */
export function isRetryableProviderError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  if (status === undefined || status === null) return true;
  if (typeof status !== "number") return false;
  if (status >= 500) return true;
  return status === 408 || status === 429 || status === 404;
}

/** Wall-clock cap on a single turn. Distinct from a user interrupt: a timeout REJECTS the turn (the
 *  orchestrator persists the error and the WS layer reports an error frame), while a user interrupt
 *  yields `interrupted: true` so the UI can show a clean "you stopped this" message. */
const MAX_TURN_MS = 180_000;

/** Truncate a tool result to a short, UI-friendly preview. */
function previewOf(result: string, max = 200): string {
  if (result.length <= max) return result;
  return result.slice(0, max) + "…";
}

export class ModelGateway {
  constructor(private readonly deps: GatewayDeps) {}

  async runTurn(
    params: RunTurnParams,
    onEvent?: (e: StreamEvent) => void
  ): Promise<TurnResult> {
    const { provider, getApiKey, recordUsage, logger } = this.deps;
    // Sticky per turn — the model that actually runs each iteration (swapped on a retryable failure
    // below). Capability checks + recordUsage attribute to THIS, not to `params.model`.
    let activeModel = params.model;

    const warnings: string[] = [];
    let toolsSkipped = false;
    let effectiveTools = params.tools;

    const caps = provider.getCapabilities(activeModel);

    // Capability gate: if the caller wants tools but the model can't, run without them and warn.
    if (params.tools?.length && !caps.supportsTools) {
      toolsSkipped = true;
      effectiveTools = undefined;
      const warning = `Model ${activeModel} does not support tool calls; running without tools.`;
      warnings.push(warning);
      logger.warn(warning);
    }

    const messages: ChatMessage[] = [...params.messages];
    const allToolCalls: ToolCall[] = [];
    const total: TurnUsage = { tokensIn: 0, tokensOut: 0, costUsd: 0 };
    let finalText = "";

    // Chain a wall-clock cap to the user signal. The provider sees the merged signal so it stops
    // streaming the moment EITHER fires. We must still distinguish the two on the way out.
    const userSignal = params.signal;
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      if (userSignal?.aborted) return; // user already stopped — don't mislabel
      timedOut = true;
      timeoutController.abort();
    }, MAX_TURN_MS);
    if (userSignal) {
      // Forward a user abort to the provider's signal so an interrupt stops in-flight streams too.
      userSignal.addEventListener("abort", () => timeoutController.abort(), { once: true });
    }

    const userAborted = (): boolean => userSignal?.aborted ?? false;
    const timedOutNow = (): boolean => timedOut;

    try {
      for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
        // Wall-clock timeout is a hard error — distinct from a user interrupt (which is clean).
        if (timedOutNow()) {
          throw new Error(`Turn exceeded ${MAX_TURN_MS}ms wall-clock cap`);
        }
        // Interrupt (SPEC §7.2): halt before opening another model turn. Apply is atomic, so there is
        // never partial document state to unwind.
        if (userAborted()) {
          return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
        }

        // Capability flag may have changed when we swapped models — re-evaluate each iteration.
        const iterCaps = provider.getCapabilities(activeModel);
        let iterTools = effectiveTools;
        if (effectiveTools?.length && !iterCaps.supportsTools) {
          iterTools = undefined;
          if (!toolsSkipped) {
            toolsSkipped = true;
            const w = `Model ${activeModel} does not support tool calls; running without tools.`;
            warnings.push(w);
            logger.warn(w);
          }
        }

        const apiKey = await getApiKey();
        let stream: AsyncIterable<StreamEvent>;
        try {
          stream = provider.streamChat({
            model: activeModel,
            messages,
            tools: iterTools,
            apiKey,
            signal: timeoutController.signal,
            ...(params.temperature !== undefined && params.temperature !== null
              ? { temperature: params.temperature }
              : {}),
          });
        } catch (err) {
          // The provider call itself rejected (network / bad response / abort). If this is a retryable
          // error AND we still have a fallback AND we haven't already switched this turn, swap
          // stickily and retry THIS iteration. The iteration's tools have not been driven yet, so
          // resumption is safe. A second failure (or no fallback) propagates — never loop on a flaky
          // provider.
          if (
            isRetryableProviderError(err) &&
            params.fallbackModel &&
            params.fallbackModel !== activeModel
          ) {
            const reason = (err as Error).message || "retryable provider error";
            const event: StreamEvent = {
              type: "model_fallback",
              from: activeModel,
              to: params.fallbackModel,
              reason,
            };
            onEvent?.(event);
            activeModel = params.fallbackModel;
            iteration -= 1; // retry the same iteration with the new model
            continue;
          }
          throw err;
        }

        let turnText = "";
        const turnToolCalls: ToolCall[] = [];
        const turnUsage: TurnUsage = { tokensIn: 0, tokensOut: 0, costUsd: 0 };

        // Same fallback swap if the provider streams, then throws partway through (e.g. a 200 response
        // followed by an idle-timeout, or the body decoder errors). Consuming the stream is an
        // `await` like any other — a throw here unwinds to the loop's catch and gets the same
        // retry-or-propagate treatment.
        let streamError: unknown = null;
        outer: try {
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
            if (userAborted() || timedOutNow()) break; // stop consuming the stream the moment we stop
          }
        } catch (err) {
          streamError = err;
        }

        if (streamError !== null) {
          if (
            isRetryableProviderError(streamError) &&
            params.fallbackModel &&
            params.fallbackModel !== activeModel
          ) {
            const reason = (streamError as Error).message || "retryable provider error";
            const event: StreamEvent = {
              type: "model_fallback",
              from: activeModel,
              to: params.fallbackModel,
              reason,
            };
            onEvent?.(event);
            activeModel = params.fallbackModel;
            iteration -= 1; // retry the same iteration with the new model
            continue;
          }
          throw streamError;
        }

        // Account for spend on every model turn (SPEC §6) — attribute to the model that ACTUALLY ran
        // (may differ from params.model after a fallback swap). Non-retryable errors and any partial
        // usage on a wasted iteration drop with the throw above; we only record on a clean completion.
        await recordUsage({ model: activeModel, agentProfileId: params.agentProfileId, ...turnUsage });
        total.tokensIn += turnUsage.tokensIn;
        total.tokensOut += turnUsage.tokensOut;
        total.costUsd += turnUsage.costUsd;

        // If we tripped the wall-clock cap, REJECT — the orchestrator turns this into an error frame.
        if (timedOutNow()) {
          throw new Error(`Turn exceeded ${MAX_TURN_MS}ms wall-clock cap`);
        }
        // If the user interrupted while this model turn streamed, stop here — do not run its tools.
        if (userAborted()) {
          finalText = turnText;
          return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
        }

        // Drive the tool loop only when tools are enabled, requested by the model, and runnable.
        if (turnToolCalls.length > 0 && !toolsSkipped && params.toolRunner) {
          allToolCalls.push(...turnToolCalls);
          messages.push({ role: "assistant", content: turnText, toolCalls: turnToolCalls });
          for (const call of turnToolCalls) {
            // Don't start another tool once interrupted (SPEC §7.2).
            if (userAborted()) {
              finalText = turnText;
              return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: true, warnings };
            }
            if (timedOutNow()) {
              throw new Error(`Turn exceeded ${MAX_TURN_MS}ms wall-clock cap`);
            }
            const result = await params.toolRunner(call);
            // Surface the tool result to the UI so failures don't vanish into a silent bubble.
            const ok = !result.startsWith("Error: ");
            onEvent?.({ type: "tool_result", id: call.id, name: call.name, ok, preview: previewOf(result) });
            messages.push({ role: "tool", content: result, toolCallId: call.id });
          }
          continue; // let the model react to the tool results
        }

        // Final answer: no tool calls (or tools unavailable) — end the loop.
        finalText = turnText;
        return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: false, warnings };
      }

      warnings.push(`Tool loop exceeded ${MAX_TOOL_ITERATIONS} iterations; stopping.`);
      logger.warn(warnings[warnings.length - 1]!);
      return { finalText, toolCalls: allToolCalls, usage: total, toolsSkipped, interrupted: false, warnings };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}
