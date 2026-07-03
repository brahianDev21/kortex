// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loading and validating KORTEX_MASTER_KEY (SPEC §11.1). The master key is a 32-byte value,
// base64-encoded, supplied via the environment and never persisted. In production a missing/invalid
// key is fatal; in explicit development mode we fall back to an ephemeral key with a loud warning.
import { randomBytes } from "node:crypto";

export type Mode = "production" | "development";

export interface Logger {
  warn: (message: string) => void;
  error: (message: string) => void;
}

const KEY_BYTES = 32;
const ENV_VAR = "KORTEX_MASTER_KEY";

/**
 * Resolve the master key from the environment.
 * - present  → must base64-decode to exactly 32 bytes, else throw.
 * - missing in production → throw (the server must refuse to start).
 * - missing in development → generate an ephemeral key and warn loudly.
 * Never logs or embeds the raw key material.
 */
export function loadMasterKey(
  env: NodeJS.ProcessEnv,
  mode: Mode,
  logger: Logger = console
): Buffer {
  const raw = env[ENV_VAR];

  if (raw === undefined || raw === "") {
    if (mode === "production") {
      throw new Error(
        `${ENV_VAR} is required: set it to a base64-encoded 32-byte key before starting the server.`
      );
    }
    logger.warn(
      `${ENV_VAR} is not set — using an EPHEMERAL key. Secrets are NOT durably encrypted and will ` +
        `be unreadable after restart. Set ${ENV_VAR} for anything beyond local development.`
    );
    return randomBytes(KEY_BYTES);
  }

  const decoded = Buffer.from(raw, "base64");
  if (decoded.length !== KEY_BYTES) {
    throw new Error(
      `${ENV_VAR} must be a base64-encoded ${KEY_BYTES}-byte key (decoded ${decoded.length} bytes).`
    );
  }
  return decoded;
}
