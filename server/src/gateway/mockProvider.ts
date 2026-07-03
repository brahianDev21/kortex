// SPDX-License-Identifier: AGPL-3.0-or-later
// A scripted ModelProvider for deterministic tests (SPEC §14) and local dev. Each "provider turn" is
// a canned list of StreamEvents; successive calls to streamChat consume successive turns.
import type {
  ModelProvider,
  ModelCapabilities,
  StreamEvent,
  StreamChatParams,
} from "./types.js";

export interface MockProviderOptions {
  capabilities: ModelCapabilities;
  /** One entry per model turn; each is the sequence of events that turn should emit. */
  turns: StreamEvent[][];
}

export class MockProvider implements ModelProvider {
  private turnIndex = 0;
  /** The API keys streamChat was called with — lets tests assert the decrypted key was used. */
  public readonly seenApiKeys: string[] = [];
  /** The messages passed on each call — lets tests assert tool results were appended. */
  public readonly seenMessages: StreamChatParams["messages"][] = [];

  constructor(private readonly opts: MockProviderOptions) {}

  getCapabilities(_model: string): ModelCapabilities {
    return this.opts.capabilities;
  }

  async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
    this.seenApiKeys.push(params.apiKey);
    this.seenMessages.push(params.messages);
    const events = this.opts.turns[this.turnIndex] ?? [{ type: "done", finishReason: "stop" }];
    this.turnIndex += 1;
    for (const event of events) {
      if (params.signal?.aborted) return; // honor interrupt so tests can drive it deterministically
      yield event;
    }
  }
}
