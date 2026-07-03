// SPDX-License-Identifier: AGPL-3.0-or-later
// Typed client for the Kortex backend. Every request carries the bearer token (SPEC §11.3); a 401 clears
// the stored token so the app falls back to the connect screen. Same-origin in dev via the Vite proxy.
import { useAuth } from "../state/auth";
import type { Palette } from "./theme";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { token } = useAuth.getState();
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 401) {
    useAuth.getState().clearToken();
    throw new ApiError(401, "That access token was rejected. Paste the one from your server console.");
  }
  if (!res.ok) {
    let message = `The server returned an error (${res.status}).`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      /* non-JSON body — keep the generic message */
    }
    throw new ApiError(res.status, message);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface OnboardingStatus {
  onboarded: boolean;
  paletteId: string | null;
  defaultModel: string | null;
  hasModelKey: boolean;
}

export interface ChatReply {
  sessionId: string;
  reply: string;
  activeAgent: string;
  routedTo: string | null;
  interrupted: boolean;
}

export const api = {
  status: () => request<OnboardingStatus>("/onboarding/status"),
  palettes: () => request<{ palettes: Palette[] }>("/onboarding/palettes").then((r) => r.palettes),
  setPalette: (paletteId: string) =>
    request<OnboardingStatus>("/workspace", {
      method: "PATCH",
      body: JSON.stringify({ paletteId }),
    }),
  connectModel: (apiKey: string, defaultModel: string) =>
    request<OnboardingStatus>("/onboarding/model", {
      method: "POST",
      body: JSON.stringify({ apiKey, defaultModel }),
    }),
  complete: () => request<{ onboarded: boolean }>("/onboarding/complete", { method: "POST" }),
  chat: (text: string, sessionId: string | null) =>
    request<ChatReply>("/chat", {
      method: "POST",
      body: JSON.stringify({ text, sessionId }),
    }),
};
