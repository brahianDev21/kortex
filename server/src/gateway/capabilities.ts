// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-model capability flags (SPEC §5.1). Defaults assume a modern tool-capable model; known
// exceptions are listed as overrides so weak models don't break the tool loop.
import type { ModelCapabilities } from "./types.js";

const DEFAULT: ModelCapabilities = {
  supportsTools: true,
  supportsStreaming: true,
  supportsJsonMode: true,
};

/** Overrides keyed by exact OpenRouter model id. Extend as models are validated. */
const OVERRIDES: Record<string, Partial<ModelCapabilities>> = {
  // Example of a text-only model that must not be driven with tools:
  // "some/legacy-model": { supportsTools: false },
};

export function resolveCapabilities(model: string): ModelCapabilities {
  return { ...DEFAULT, ...(OVERRIDES[model] ?? {}) };
}
