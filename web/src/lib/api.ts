// SPDX-License-Identifier: AGPL-3.0-or-later
// Typed client for the Kortex backend. Every request carries the bearer token (SPEC §11.3); a 401 clears
// the stored token so the app falls back to the connect screen. Same-origin in dev via the Vite proxy.
import { useAuth } from "../state/auth";
import type { Palette } from "./theme";
import type { Doc } from "./blocks";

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
  // Only declare a JSON body when we actually send one — Fastify rejects an empty body that still
  // carries `Content-Type: application/json` (e.g. a body-less DELETE or POST) with a 400.
  const hasBody = init?.body != null;
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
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

/** A page row from the backend (a subset of the Prisma Page we actually use). */
export interface PageMeta {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  agentProfileId: string | null;
  order: number;
  deletedAt: string | null;
}

/** A page plus its nested children — the shape `GET /pages` returns. */
export type PageNode = PageMeta & { children: PageNode[] };

/** One recorded edit of a page (SPEC §6). `diff` (the reverse patch) is omitted — the UI never needs it. */
export interface PageRevision {
  id: string;
  pageId: string;
  author: string;
  agentProfileId: string | null;
  summary: string | null;
  createdAt: string;
}

/** Raised when a subpage is created under an agent-owned parent (SPEC §7). */
export interface OwnershipQuestion {
  parentAgentProfileId: string;
}

export type OwnershipChoice = "parent" | "new";

/** One day's aggregated token/cost totals, ordered ascending by date. */
export interface UsageByDay {
  date: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

/** One row per model, ordered descending by `costUsd`. */
export interface UsageByModel {
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  turns: number;
}

/** One row per agent profile, ordered descending by `costUsd`. */
export interface UsageByAgent {
  agentProfileId: string;
  label: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  turns: number;
}

/** Shape returned by `GET /usage` — powers the Phase 1.5 dashboard (SPEC §6, §8). */
export interface UsageSummary {
  totals: { tokensIn: number; tokensOut: number; costUsd: number; turns: number };
  byDay: UsageByDay[];
  byModel: UsageByModel[];
  byAgent: UsageByAgent[];
}

/** Date-range filter for the usage view; "all" omits the query param. */
export type UsageRange = "7d" | "30d" | "all";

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

  // --- Dashboard (SPEC §8) ---
  usage: (range?: UsageRange) =>
    request<UsageSummary>(range && range !== "all" ? `/usage?range=${range}` : "/usage"),
  setDefaultModel: (defaultModel: string) =>
    request<OnboardingStatus>("/workspace", {
      method: "PATCH",
      body: JSON.stringify({ defaultModel }),
    }),
  setModelKey: (apiKey: string) =>
    request<OnboardingStatus>("/model-key", { method: "PUT", body: JSON.stringify({ apiKey }) }),

  // --- Pages (SPEC §6, §8.3) ---
  tree: () => request<{ pages: PageNode[] }>("/pages").then((r) => r.pages),
  // There is no single-page GET; version 0 is the live content.
  pageContent: (id: string) =>
    request<{ content: Doc }>(`/pages/${id}/versions/0`).then((r) => r.content),
  createPage: (title = "Untitled") =>
    request<{ page: PageMeta; ownershipQuestion: OwnershipQuestion | null }>("/pages", {
      method: "POST",
      body: JSON.stringify({ title }),
    }),
  createSubpage: (parentId: string, title = "Untitled") =>
    request<{ page: PageMeta; ownershipQuestion: OwnershipQuestion | null }>("/pages", {
      method: "POST",
      body: JSON.stringify({ title, parentId }),
    }),
  renamePage: (id: string, title: string) =>
    request<{ page: PageMeta }>(`/pages/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),
  movePage: (id: string, parentId: string | null, order?: number) =>
    request<{ page: PageMeta }>(`/pages/${id}/move`, {
      method: "POST",
      body: JSON.stringify({ parentId, ...(order !== undefined ? { order } : {}) }),
    }),
  trashPage: (id: string) =>
    request<{ trashed: number }>(`/pages/${id}`, { method: "DELETE" }),
  listTrash: () => request<{ pages: PageMeta[] }>("/trash").then((r) => r.pages),
  restorePage: (id: string) =>
    request<{ restored: number }>(`/pages/${id}/restore`, { method: "POST" }),
  saveContent: (id: string, content: Doc) =>
    request<{ revisionId: string }>(`/pages/${id}/content`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),

  // --- Revision history (SPEC §6, §13) ---
  listRevisions: (id: string) =>
    request<{ revisions: PageRevision[] }>(`/pages/${id}/revisions`).then((r) => r.revisions),
  // Reconstruct the version `stepsBack` edits before the live head (0 = live).
  pageVersion: (id: string, stepsBack: number) =>
    request<{ content: Doc }>(`/pages/${id}/versions/${stepsBack}`).then((r) => r.content),
  // Undo the most recent edit; a 409 ("nothing to undo") surfaces as an ApiError.
  undoPage: (id: string) =>
    request<{ content: Doc }>(`/pages/${id}/undo`, { method: "POST" }).then((r) => r.content),
  resolveOwnership: (id: string, choice: OwnershipChoice) =>
    request<{ page: PageMeta; createdProfileId: string | null }>(`/pages/${id}/ownership`, {
      method: "POST",
      body: JSON.stringify({ choice }),
    }),
};
