// SPDX-License-Identifier: AGPL-3.0-or-later
// First contact: the operator started the backend, which printed a single-user access token to the
// console. They paste it here. We verify it against /onboarding/status before keeping it, so a wrong
// token gives an answer immediately rather than a silent bounce.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../state/auth";
import { api, ApiError } from "../lib/api";
import { Brand, Button, TextInput, Tag } from "../ui";

export function ConnectGate(): JSX.Element {
  const setToken = useAuth((s) => s.setToken);
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function connect(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = value.trim();
    if (!token || checking) return;
    setChecking(true);
    setError(null);
    setToken(token); // the api client reads the token from the store
    try {
      const status = await api.status();
      queryClient.setQueryData(["status"], status); // seed the cache so App renders immediately
    } catch (err) {
      // On 401 the client already cleared the token; surface why so they can fix it.
      setError(err instanceof ApiError ? err.message : "Something went wrong reaching the server.");
      setChecking(false);
    }
  }

  return (
    <div className="grid min-h-full place-items-center px-6">
      <form onSubmit={connect} className="w-full max-w-prose animate-rise-in">
        <Brand size={26} />
        <h1 className="mt-8 font-display text-3xl font-semibold tracking-tight">Connect to your workspace</h1>
        <p className="mt-3 leading-relaxed text-muted">
          When you started the Kortex server it printed an access token, once. Paste it here to sign in.
        </p>

        <div className="mt-7 space-y-2">
          <label htmlFor="token" className="block text-sm text-muted">
            Access token
          </label>
          <TextInput
            id="token"
            mono
            autoFocus
            spellCheck={false}
            placeholder="kxt_…"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "token-error" : undefined}
          />
          {error && (
            <p id="token-error" className="text-sm text-accent" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="mt-6 flex items-center gap-4">
          <Button type="submit" disabled={!value.trim() || checking}>
            {checking ? "Checking…" : "Connect"}
          </Button>
          <p className="text-xs text-faint">
            Look for <Tag>Kortex access token</Tag> in the server logs.
          </p>
        </div>
      </form>
    </div>
  );
}
