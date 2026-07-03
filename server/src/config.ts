// SPDX-License-Identifier: AGPL-3.0-or-later
// Runtime configuration (SPEC §11.3). The backend binds to localhost by default; exposing it on a
// network interface is an explicit opt-in, and the access token stays required either way.
import type { Mode } from "./crypto/masterKey.js";

export interface ServerConfig {
  mode: Mode;
  host: string;
  port: number;
  exposed: boolean;
}

export function resolveConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const mode: Mode = env.NODE_ENV === "production" ? "production" : "development";
  const exposed = env.KORTEX_EXPOSE === "true";
  const host = exposed ? (env.KORTEX_HOST ?? "0.0.0.0") : "127.0.0.1";
  const port = Number.parseInt(env.PORT ?? "", 10) || 3000;
  return { mode, host, port, exposed };
}
