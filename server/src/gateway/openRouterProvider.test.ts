// SPDX-License-Identifier: AGPL-3.0-or-later
// A stalled OpenRouter connection used to hang a turn forever (no bytes, no close, no throw) — nothing
// ever reached the client. `streamChat` now aborts a read that goes idle too long; this proves it throws
// instead of hanging, using an injectable short timeout so the test itself stays fast (SPEC §14).
import { describe, it, expect } from "vitest";
import { OpenRouterProvider } from "./openRouterProvider.js";

/** A response whose body never emits a chunk and never closes — simulates a stalled SSE connection. */
function stalledResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start() {
      // deliberately never enqueue or close
    },
  });
  return new Response(body, { status: 200 });
}

async function drain(provider: OpenRouterProvider): Promise<void> {
  for await (const _event of provider.streamChat({
    model: "openai/gpt-4o",
    messages: [{ role: "user", content: "hi" }],
    apiKey: "sk-or-TEST",
  })) {
    // no-op — the point is whether iteration ever settles
  }
}

describe("OpenRouterProvider idle timeout", () => {
  it("throws instead of hanging forever when the stream stalls", async () => {
    const fetchImpl = (async () => stalledResponse()) as unknown as typeof fetch;
    const provider = new OpenRouterProvider({ fetchImpl, idleTimeoutMs: 30 });

    await expect(drain(provider)).rejects.toThrow(/stalled/i);
  });

  it("does not time out a stream that keeps delivering chunks within the idle window", async () => {
    const encoder = new TextEncoder();
    const fetchImpl = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":"hi"}}]}\n\n`));
          setTimeout(() => {
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          }, 20);
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const provider = new OpenRouterProvider({ fetchImpl, idleTimeoutMs: 200 });

    await expect(drain(provider)).resolves.toBeUndefined();
  });
});
