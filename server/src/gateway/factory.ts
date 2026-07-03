// SPDX-License-Identifier: AGPL-3.0-or-later
// Assembles a runtime ModelGateway from a provider + the master key. Keeps the decrypted OpenRouter key
// confined to the getApiKey closure — it flows to the provider only, never logged or returned (SPEC §11.1).
import { ModelGateway } from "./modelGateway.js";
import type { ModelProvider } from "./types.js";
import { recordUsage } from "../usageRepo.js";
import { getSecret } from "../secretRepo.js";

/** Secret name the OpenRouter API key is stored under (onboarding writes it here). */
export const OPENROUTER_SECRET = "openrouter_api_key";

export function buildGateway(deps: {
  provider: ModelProvider;
  masterKey: Buffer;
}): ModelGateway {
  return new ModelGateway({
    provider: deps.provider,
    getApiKey: async () => {
      const key = await getSecret(OPENROUTER_SECRET, deps.masterKey);
      if (!key) throw new Error("No model connected: set the OpenRouter key via onboarding first.");
      return key;
    },
    recordUsage,
    logger: { warn: (m) => console.warn(m) },
  });
}
