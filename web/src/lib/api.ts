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
  /** Optional backup model — engaged when the primary errors retryably. */
  fallbackModel: string | null;
  hasModelKey: boolean;
}

export interface ChatReply {
  sessionId: string;
  reply: string;
  activeAgent: string;
  routedTo: string | null;
  interrupted: boolean;
}

/** One persisted chat message returned by `GET /chat/sessions/:id/messages`. The full Prisma Message
 *  also carries `toolCalls` (audit JSON); the UI re-renders history from `role`+`content` alone and
 *  does not surface tool-call history per turn. */
export interface ChatMessage {
  id: string;
  role: string;
  content: string;
  agentProfileId: string | null;
  createdAt: string;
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

/** An agent profile as the dashboard editor sees it (SPEC §8.4, §11.2). */
export interface AgentProfile {
  id: string;
  name: string;
  /** Legacy free-form prompt. Kept for backward compatibility but no longer composed into the prompt. */
  systemPrompt: string | null;
  allowedTools: string[];
  model: string | null;
  role: string | null;
  rules: string | null;
  skills: string[];
  context: string | null;
  temperature: number | null;
  isMaster: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One tool from the orchestrator's catalogue (SPEC §11.2). */
export interface AgentTool {
  name: string;
  description: string;
  /** True for destructive tools that are confirmation-gated at call time. */
  destructive: boolean;
}

/** Editable fields shared by POST /agents and PATCH /agents/:id. */
export interface AgentProfileEditableFields {
  name?: string;
  systemPrompt?: string | null;
  allowedTools?: string[];
  model?: string | null;
  role?: string | null;
  rules?: string | null;
  skills?: string[];
  context?: string | null;
  temperature?: number | null;
  isMaster?: boolean;
}

// --- Notion import (SPEC §8.5) -------------------------------------------

/** One outline row in a Notion import preview. Mirrors the agent's outline shape. */
export interface ImportOutlineEntry {
  id: string;
  type: string;
  summary: string;
  depth: number;
}

/** One page in a parsed import — root + nested children matching the workspace's tree shape. */
export interface ImportTreeNode {
  path: string;
  title: string;
  doc: Doc;
  rootBlockIds: string[];
  children: ImportTreeNode[];
}

/** The `POST /import/preview` payload — a tree + per-page outlines; nothing is persisted. */
export interface ImportPreviewPayload {
  tree: ImportTreeNode[];
  outlines: { path: string; title: string; outline: ImportOutlineEntry[] }[];
}

/** What `POST /import/commit` returns on success — the pages that were actually created. */
export interface ImportCommitPayload {
  pages: { id: string; title: string; parentId: string | null }[];
}

/** Payload for the two import endpoints. `kind` is the discriminator; for a zip the file is sent
 *  as base64 because the body is JSON (uniform auth + body parsing). */
export interface ImportMarkdownRequest {
  kind: "markdown";
  filename: string;
  content: string;
  parentId?: string | null;
}
export interface ImportZipRequest {
  kind: "zip";
  contentBase64: string;
  filename?: string;
  parentId?: string | null;
}
export type ImportRequest = ImportMarkdownRequest | ImportZipRequest;

// --- Tasks (global to-do store) ---
export interface Task {
  id: string;
  title: string;
  description: string | null;
  /** ISO string or null. */
  dueDate: string | null;
  type: string;
  completed: boolean;
  sourcePageId: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskListParams {
  type?: string;
  /** ISO date strings bounding the due-date range (the calendar views). */
  from?: string;
  to?: string;
  includeUndated?: boolean;
}

/** Fields writable on create/update; `dueDate: null` clears the date. */
export interface TaskInput {
  title?: string;
  description?: string | null;
  dueDate?: string | null;
  type?: string;
  completed?: boolean;
  sourcePageId?: string | null;
  order?: number;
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
  // Replay one stored session's messages — used to rehydrate the visible transcript on mount so a
  // reload doesn't open to an empty pane.
  sessionMessages: (id: string) =>
    request<{ messages: ChatMessage[] }>(`/chat/sessions/${id}/messages`).then((r) => r.messages),
  // `/compact`: fold the session into a recap and continue in the returned fresh session id.
  compactSession: (id: string) =>
    request<{ sessionId: string; summary: string; compactedMessages: number }>(
      `/chat/sessions/${id}/compact`,
      { method: "POST" }
    ),

  // --- Dashboard (SPEC §8) ---
  usage: (range?: UsageRange) =>
    request<UsageSummary>(range && range !== "all" ? `/usage?range=${range}` : "/usage"),
  setDefaultModel: (defaultModel: string) =>
    request<OnboardingStatus>("/workspace", {
      method: "PATCH",
      body: JSON.stringify({ defaultModel }),
    }),
  // `null` CLEARs the workspace's configured fallback (sends an explicit null); `undefined` callers
  // should omit the key entirely so the server treats it as "leave unchanged". The mutation pair is
  // set/clear so the dashboard's Clear button can actually empty the slot.
  setFallbackModel: (fallbackModel: string | null) =>
    request<OnboardingStatus>("/workspace", {
      method: "PATCH",
      body: JSON.stringify({ fallbackModel }),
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

  // --- Agent profiles (SPEC §7, §8.4) ---
  agents: () => request<{ agents: AgentProfile[] }>("/agents").then((r) => r.agents),
  agent: (id: string) =>
    request<{ agent: AgentProfile }>(`/agents/${id}`).then((r) => r.agent),
  agentTools: () =>
    request<{ tools: AgentTool[] }>("/agents/tools").then((r) => r.tools),
  createAgent: (fields: AgentProfileEditableFields) =>
    request<{ agent: AgentProfile }>("/agents", {
      method: "POST",
      body: JSON.stringify(fields),
    }).then((r) => r.agent),
  updateAgent: (id: string, patch: AgentProfileEditableFields) =>
    request<{ agent: AgentProfile }>(`/agents/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }).then((r) => r.agent),
  deleteAgent: (id: string) =>
    request<{ removed: number }>(`/agents/${id}`, { method: "DELETE" }).then((r) => r.removed),

  // --- Tasks (global to-do store) ---
  listTasks: (params: TaskListParams = {}) => {
    const q = new URLSearchParams();
    if (params.type !== undefined) q.set("type", params.type);
    if (params.from !== undefined) q.set("from", params.from);
    if (params.to !== undefined) q.set("to", params.to);
    if (params.includeUndated) q.set("includeUndated", "true");
    const qs = q.toString();
    return request<{ tasks: Task[] }>(`/tasks${qs ? `?${qs}` : ""}`).then((r) => r.tasks);
  },
  createTask: (input: TaskInput) =>
    request<{ task: Task }>("/tasks", {
      method: "POST",
      body: JSON.stringify(input),
    }).then((r) => r.task),
  updateTask: (id: string, patch: TaskInput) =>
    request<{ task: Task }>(`/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }).then((r) => r.task),
  deleteTask: (id: string) => request<void>(`/tasks/${id}`, { method: "DELETE" }),

  // --- Notion import (SPEC §8.5) ---
  // The preview endpoint parses the upload and returns a tree + outlines; it never persists. The
  // commit endpoint is the only one that creates pages — confirmation-gated, per SPEC §11.2.
  importPreview: (req: ImportRequest) =>
    request<ImportPreviewPayload>("/import/preview", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  importCommit: (req: ImportRequest) =>
    request<ImportCommitPayload>("/import/commit", {
      method: "POST",
      body: JSON.stringify(req),
    }),
};
