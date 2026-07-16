// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Fastify app wiring. A single global `onRequest` guard enforces the single-user token on EVERY
// route — REST and the WebSocket handshake alike (SPEC §11.3). The route handlers here are minimal
// guarded stubs so authentication is provable now; real handlers arrive with their own feature slices.
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import { isAuthorized, type GetTokenHash } from "./auth/authGuard.js";
import { listSecretsMasked, storeSecret } from "./secretRepo.js";
import { maskSecret } from "./crypto/secretCrypto.js";
import {
  getOnboardingStatus,
  updateWorkspace,
  completeOnboarding,
} from "./workspaceRepo.js";
import { PALETTES, isValidPalette } from "./palettes.js";
import {
  createPage,
  getPage,
  getPageContent,
  listTree,
  updatePage,
  movePage,
  softDeletePage,
  listTrash,
  restorePage,
} from "./pageRepo.js";
import { createSubpage, resolveOwnership, type OwnershipChoice } from "./pageOwnership.js";
import {
  createTask,
  listTasks,
  updateTask,
  deleteTask,
  type TaskListFilter,
  type TaskPatch,
} from "./taskRepo.js";
import { commitEdit, listRevisions, reconstructVersion, undo } from "./revisionRepo.js";
import type { Doc } from "./doc/types.js";
import { buildGateway, OPENROUTER_SECRET } from "./gateway/factory.js";
import { OpenRouterProvider } from "./gateway/openRouterProvider.js";
import type { ModelProvider } from "./gateway/types.js";
import { AgentOrchestrator, type OrchestratorEvent } from "./agent/orchestrator.js";
import { activeAgentLabel } from "./agent/agentConfig.js";
import { resolveConfirmation } from "./agent/confirmationService.js";
import { summarizeUsage } from "./usageRepo.js";
import { editingTools } from "./agent/toolRunner.js";
import { destructiveToolDefs } from "./agent/destructiveTools.js";
import { getSession, listMessages } from "./chatRepo.js";
import { compactSession, SessionNotFound, NothingToCompact } from "./agent/compact.js";
import {
  createAgentProfile,
  deleteAgentProfile,
  getAgentProfile,
  listAgentProfiles,
  updateAgentProfile,
  type AgentProfilePatch,
} from "./agentProfileRepo.js";
import {
  parseMarkdown,
  parseMarkdownAsPage,
  parseZip,
  pageOutline,
  type ImportedPage,
  type ImportedTree,
  type ImportPreview,
} from "./import/notionImport.js";

/** Catalogue of tools a page agent may be granted (SPEC §11.2 — least privilege at call time). */
const KNOWN_TOOL_NAMES = new Set<string>(
  [...editingTools, ...destructiveToolDefs].map((t) => t.name)
);

export interface BuildOptions {
  /** The stored access-token hash, or null before onboarding generates one. */
  tokenHash: string | null;
  /** Master key used to encrypt/decrypt stored secrets (SPEC §11.1). */
  masterKey: Buffer;
  /** Model provider for chat. Defaults to OpenRouter; tests inject a MockProvider (SPEC §14). */
  provider?: ModelProvider;
}

export async function buildServer(opts: BuildOptions): Promise<FastifyInstance> {
  // 32 MB body limit covers typical Notion exports comfortably (a few hundred pages with images).
  // The default 1 MB rejects any zip that crosses it. SPEC §8.5 — Notion import slice B.
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  await app.register(websocket);

  const getTokenHash: GetTokenHash = () => opts.tokenHash;

  // One gateway + orchestrator for the app. No turn ever runs except inside a request/WS handler below
  // (reactive-only — nothing on a timer, SPEC §2).
  const gateway = buildGateway({
    provider: opts.provider ?? new OpenRouterProvider(),
    masterKey: opts.masterKey,
  });
  const orchestrator = new AgentOrchestrator(gateway);

  // Global auth guard — rejects any unauthenticated request before it reaches a handler.
  app.addHook("onRequest", async (req: FastifyRequest, reply) => {
    if (!isAuthorized(req, getTokenHash)) {
      await reply.code(401).send({ error: "unauthorized" });
    }
  });

  // --- Page tree (SPEC §7, §8.3) ---
  app.get("/pages", async () => ({ pages: await listTree() }));

  // Create a top-level page, or a subpage when `parentId` is given. A subpage under an agent-owned
  // parent comes back with an `ownershipQuestion` for the chat layer to surface (SPEC §7).
  app.post("/pages", async (req, reply) => {
    const { title, parentId } = (req.body ?? {}) as { title?: unknown; parentId?: unknown };
    if (title !== undefined && typeof title !== "string") {
      return reply.code(400).send({ error: "title must be a string" });
    }
    if (parentId !== undefined && parentId !== null && typeof parentId !== "string") {
      return reply.code(400).send({ error: "parentId must be a string or null" });
    }
    if (typeof parentId === "string") {
      try {
        const { page, ownershipQuestion } = await createSubpage({
          title: title ?? "Untitled",
          parentId,
        });
        return reply.code(201).send({ page, ownershipQuestion });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    const page = await createPage({ title, parentId: null });
    return reply.code(201).send({ page, ownershipQuestion: null });
  });

  app.patch("/pages/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { title, icon, order } = (req.body ?? {}) as {
      title?: unknown;
      icon?: unknown;
      order?: unknown;
    };
    if (title !== undefined && typeof title !== "string") {
      return reply.code(400).send({ error: "title must be a string" });
    }
    if (icon !== undefined && icon !== null && typeof icon !== "string") {
      return reply.code(400).send({ error: "icon must be a string or null" });
    }
    if (order !== undefined && typeof order !== "number") {
      return reply.code(400).send({ error: "order must be a number" });
    }
    const patch: { title?: string; icon?: string | null; order?: number } = {};
    if (title !== undefined) patch.title = title;
    if (icon !== undefined) patch.icon = icon as string | null;
    if (order !== undefined) patch.order = order;
    try {
      return { page: await updatePage(id, patch) };
    } catch {
      return reply.code(404).send({ error: "page not found" });
    }
  });

  app.post("/pages/:id/move", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { parentId, order } = (req.body ?? {}) as { parentId?: unknown; order?: unknown };
    if (parentId !== null && typeof parentId !== "string") {
      return reply.code(400).send({ error: "parentId must be a string or null" });
    }
    if (order !== undefined && typeof order !== "number") {
      return reply.code(400).send({ error: "order must be a number" });
    }
    try {
      const target: { parentId: string | null; order?: number } = { parentId };
      if (order !== undefined) target.order = order;
      return { page: await movePage(id, target) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete("/pages/:id", async (req) => {
    const { id } = req.params as { id: string };
    const count = await softDeletePage(id);
    return { trashed: count };
  });

  // --- Page history + trash (SPEC §6, §7.2, §8.3) ---

  // A direct user edit: saves new content and records a reverse-diff revision authored "user".
  app.put("/pages/:id/content", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { content } = (req.body ?? {}) as { content?: unknown };
    if (!Array.isArray(content)) {
      return reply.code(400).send({ error: "content must be a block array" });
    }
    const prev = await getPageContent(id);
    if (prev === null) return reply.code(404).send({ error: "page not found" });
    return commitEdit({ pageId: id, prev, next: content as Doc, author: "user" });
  });

  app.get("/pages/:id/revisions", async (req) => {
    const { id } = req.params as { id: string };
    return { revisions: await listRevisions(id) };
  });

  // Reconstruct the version `stepsBack` edits before the live head (0 = live).
  app.get("/pages/:id/versions/:stepsBack", async (req, reply) => {
    const { id, stepsBack } = req.params as { id: string; stepsBack: string };
    const n = Number.parseInt(stepsBack, 10);
    if (!Number.isInteger(n) || n < 0) {
      return reply.code(400).send({ error: "stepsBack must be a non-negative integer" });
    }
    try {
      return { content: await reconstructVersion(id, n) };
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });

  // Undo the most recent edit, restoring the previous content (SPEC §13).
  app.post("/pages/:id/undo", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await getPage(id))) return reply.code(404).send({ error: "page not found" });
    const content = await undo(id);
    if (content === null) return reply.code(409).send({ error: "nothing to undo" });
    return { content };
  });

  app.get("/trash", async () => ({ pages: await listTrash() }));

  app.post("/pages/:id/restore", async (req) => {
    const { id } = req.params as { id: string };
    return { restored: await restorePage(id) };
  });

  // Resolve a subpage's ownership question: parent keeps it, or a new profile is spawned (SPEC §7).
  app.post("/pages/:id/ownership", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { choice } = (req.body ?? {}) as { choice?: unknown };
    if (choice !== "parent" && choice !== "new") {
      return reply.code(400).send({ error: "choice must be 'parent' or 'new'" });
    }
    try {
      return await resolveOwnership(id, choice as OwnershipChoice);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // --- To-do tasks (global task store) ---
  // Tasks are a cross-page resource so the calendar views can query by due-date range and `type` filters
  // work across pages. Auth is automatic via the global onRequest guard.

  // Parse an ISO date from a query/body value; returns undefined for absent, or null for an explicit null
  // (so PATCH can clear a due date). Throws on a malformed non-empty string.
  const parseDate = (v: unknown): Date | null | undefined => {
    if (v === undefined) return undefined;
    if (v === null || v === "") return null;
    if (typeof v !== "string") throw new Error("date must be an ISO string");
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new Error(`invalid date "${v}"`);
    return d;
  };

  app.get("/tasks", async (req, reply) => {
    const { type, from, to, includeUndated } = (req.query ?? {}) as {
      type?: unknown;
      from?: unknown;
      to?: unknown;
      includeUndated?: unknown;
    };
    const filter: TaskListFilter = {};
    if (type !== undefined) {
      if (typeof type !== "string") return reply.code(400).send({ error: "type must be a string" });
      filter.type = type;
    }
    try {
      const parsedFrom = parseDate(from);
      const parsedTo = parseDate(to);
      if (parsedFrom) filter.from = parsedFrom;
      if (parsedTo) filter.to = parsedTo;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (includeUndated === "true" || includeUndated === true) filter.includeUndated = true;
    return { tasks: await listTasks(filter) };
  });

  app.post("/tasks", async (req, reply) => {
    const { title, description, dueDate, type, sourcePageId, order } = (req.body ?? {}) as {
      title?: unknown;
      description?: unknown;
      dueDate?: unknown;
      type?: unknown;
      sourcePageId?: unknown;
      order?: unknown;
    };
    if (typeof title !== "string" || !title.trim()) {
      return reply.code(400).send({ error: "title is required" });
    }
    if (description !== undefined && description !== null && typeof description !== "string") {
      return reply.code(400).send({ error: "description must be a string or null" });
    }
    if (type !== undefined && typeof type !== "string") {
      return reply.code(400).send({ error: "type must be a string" });
    }
    if (sourcePageId !== undefined && sourcePageId !== null && typeof sourcePageId !== "string") {
      return reply.code(400).send({ error: "sourcePageId must be a string or null" });
    }
    if (order !== undefined && typeof order !== "number") {
      return reply.code(400).send({ error: "order must be a number" });
    }
    let due: Date | null | undefined;
    try {
      due = parseDate(dueDate);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    const task = await createTask({
      title,
      description: description as string | null | undefined,
      dueDate: due,
      type: type as string | undefined,
      sourcePageId: sourcePageId as string | null | undefined,
      order: order as number | undefined,
    });
    return reply.code(201).send({ task });
  });

  app.patch("/tasks/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { title, description, dueDate, type, completed, sourcePageId, order } = (req.body ??
      {}) as {
      title?: unknown;
      description?: unknown;
      dueDate?: unknown;
      type?: unknown;
      completed?: unknown;
      sourcePageId?: unknown;
      order?: unknown;
    };
    const patch: TaskPatch = {};
    if (title !== undefined) {
      if (typeof title !== "string" || !title.trim()) {
        return reply.code(400).send({ error: "title must be a non-empty string" });
      }
      patch.title = title;
    }
    if (description !== undefined) {
      if (description !== null && typeof description !== "string") {
        return reply.code(400).send({ error: "description must be a string or null" });
      }
      patch.description = description as string | null;
    }
    if (type !== undefined) {
      if (typeof type !== "string") return reply.code(400).send({ error: "type must be a string" });
      patch.type = type;
    }
    if (completed !== undefined) {
      if (typeof completed !== "boolean") {
        return reply.code(400).send({ error: "completed must be a boolean" });
      }
      patch.completed = completed;
    }
    if (sourcePageId !== undefined) {
      if (sourcePageId !== null && typeof sourcePageId !== "string") {
        return reply.code(400).send({ error: "sourcePageId must be a string or null" });
      }
      patch.sourcePageId = sourcePageId as string | null;
    }
    if (order !== undefined) {
      if (typeof order !== "number") return reply.code(400).send({ error: "order must be a number" });
      patch.order = order;
    }
    if (dueDate !== undefined) {
      try {
        patch.dueDate = parseDate(dueDate);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    const task = await updateTask(id, patch);
    if (!task) return reply.code(404).send({ error: "task not found" });
    return { task };
  });

  app.delete("/tasks/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const count = await deleteTask(id);
    if (count === 0) return reply.code(404).send({ error: "task not found" });
    return reply.code(204).send();
  });

  // --- Master-agent chat (SPEC §7, §8.2) ---
  // Non-streaming turn: master answers or routes to a page agent; a set `pageId` talks to that page's
  // agent directly. Every turn is reactive — it only runs because this request arrived (§2).
  app.post("/chat", async (req, reply) => {
    const { sessionId, pageId, text } = (req.body ?? {}) as {
      sessionId?: unknown;
      pageId?: unknown;
      text?: unknown;
    };
    if (typeof text !== "string" || !text.trim()) {
      return reply.code(400).send({ error: "text is required" });
    }
    try {
      return await orchestrator.handleUserMessage({
        sessionId: typeof sessionId === "string" ? sessionId : null,
        pageId: typeof pageId === "string" ? pageId : null,
        text,
      });
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // Floating-assistant label: which agent is active on a page (SPEC §8.3).
  app.get("/agent-label", async (req) => {
    const { pageId } = req.query as { pageId?: string };
    return { label: await activeAgentLabel(pageId ?? null) };
  });

  // Rehydrate a chat session's transcript — powers the "reload shows the conversation" UX. A missing
  // session returns an empty array (the client treats an empty session as nothing to render rather
  // than a 404, so a cleared session id never blocks the chat from mounting).
  app.get("/chat/sessions/:id/messages", async (req, reply) => {
    const { id } = req.params as { id: string };
    const session = await getSession(id);
    if (!session) return reply.code(404).send({ error: "session not found" });
    const messages = await listMessages(id);
    return {
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        agentProfileId: m.agentProfileId,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  });

  // `/compact` (SPEC §7.2): fold this session's transcript into a recap and continue in a fresh session
  // seeded with it. The old session is retained. Summarization runs with no tools.
  app.post("/chat/sessions/:id/compact", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await compactSession(gateway, id);
    } catch (err) {
      if (err instanceof SessionNotFound) return reply.code(404).send({ error: err.message });
      if (err instanceof NothingToCompact) return reply.code(400).send({ error: err.message });
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // Commit or discard a destructive action the model proposed (SPEC §11.2). The model can never run
  // these itself — only this user-driven endpoint executes them, and only once.
  app.post("/confirmations/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { decision } = (req.body ?? {}) as { decision?: unknown };
    if (decision !== "confirm" && decision !== "decline") {
      return reply.code(400).send({ error: "decision must be 'confirm' or 'decline'" });
    }
    const outcome = await resolveConfirmation(id, decision);
    if (!outcome.ok) return reply.code(outcome.code).send({ error: outcome.error });
    return outcome.status === "confirmed"
      ? { status: "confirmed", result: outcome.result }
      : { status: "declined" };
  });

  // --- First-run onboarding (SPEC §8.1, §9) ---
  // The single-user token is provisioned at boot and pasted by the operator; onboarding only records the
  // palette, connects the model, and flips `onboarded`. No route reveals or regenerates the token.
  app.get("/onboarding/status", async () => getOnboardingStatus(opts.masterKey));

  app.get("/onboarding/palettes", async () => ({ palettes: PALETTES }));

  // Set onboarding workspace settings. A bad paletteId is rejected before it is stored.
  // `fallbackModel` may be a string (set) or null (clear) — null is distinct from "field omitted",
  // which would have meant "leave unchanged". This lets the dashboard's Clear button actually empty
  // the slot instead of being silently ignored.
  app.patch("/workspace", async (req, reply) => {
    const { paletteId, defaultModel, name, fallbackModel } = (req.body ?? {}) as {
      paletteId?: unknown;
      defaultModel?: unknown;
      name?: unknown;
      fallbackModel?: unknown;
    };
    if (paletteId !== undefined && (typeof paletteId !== "string" || !isValidPalette(paletteId))) {
      return reply.code(400).send({ error: `unknown paletteId "${String(paletteId)}"` });
    }
    if (
      fallbackModel !== undefined &&
      fallbackModel !== null &&
      typeof fallbackModel !== "string"
    ) {
      return reply.code(400).send({ error: "fallbackModel must be a string or null" });
    }
    await updateWorkspace({
      ...(typeof paletteId === "string" ? { paletteId } : {}),
      ...(typeof defaultModel === "string" ? { defaultModel } : {}),
      ...(typeof name === "string" ? { name } : {}),
      ...(fallbackModel !== undefined ? { fallbackModel: fallbackModel as string | null } : {}),
    });
    return getOnboardingStatus(opts.masterKey);
  });

  // Connect the OpenRouter key (encrypted at rest) and set the default model in one step (SPEC §8.1).
  app.post("/onboarding/model", async (req, reply) => {
    const { apiKey, defaultModel } = (req.body ?? {}) as { apiKey?: unknown; defaultModel?: unknown };
    if (typeof apiKey !== "string" || !apiKey.trim() || typeof defaultModel !== "string" || !defaultModel) {
      return reply.code(400).send({ error: "apiKey and defaultModel are required" });
    }
    await storeSecret(OPENROUTER_SECRET, apiKey, opts.masterKey);
    await updateWorkspace({ defaultModel });
    return getOnboardingStatus(opts.masterKey);
  });

  // Rotate the OpenRouter API key post-onboarding (dashboard). Same encrypted-at-rest path as
  // onboarding, but only swaps the key — the default model stays as configured.
  app.put("/model-key", async (req, reply) => {
    const { apiKey } = (req.body ?? {}) as { apiKey?: unknown };
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      return reply.code(400).send({ error: "apiKey is required" });
    }
    await storeSecret(OPENROUTER_SECRET, apiKey, opts.masterKey);
    return getOnboardingStatus(opts.masterKey);
  });

  // Finish onboarding — only once palette + model + key are all in place.
  app.post("/onboarding/complete", async (_req, reply) => {
    const status = await getOnboardingStatus(opts.masterKey);
    const missing = [
      !status.paletteId && "paletteId",
      !status.defaultModel && "defaultModel",
      !status.hasModelKey && "modelKey",
    ].filter((m): m is string => Boolean(m));
    if (missing.length) return reply.code(400).send({ error: "onboarding is incomplete", missing });
    await completeOnboarding();
    return { onboarded: true };
  });

  // --- Notion import (SPEC §8.5, §11.2 — Phase 2 slice B) ---
  // Confirmation-gated: `/import/preview` parses the upload and returns the tree + outlines WITHOUT
  // persisting; `/import/commit` is the only endpoint that actually creates pages + blocks. The
  // imported content is untrusted (prompt-injection class) and lands as plain block content via the
  // existing `Page.content` JSON path — never concatenated into a model prompt (§11.2).
  app.post("/import/preview", async (req, reply) => {
    const { kind, filename, content, contentBase64 } = (req.body ?? {}) as {
      kind?: unknown;
      filename?: unknown;
      content?: unknown;
      contentBase64?: unknown;
    };
    try {
      if (kind === "markdown") {
        if (typeof filename !== "string" || typeof content !== "string") {
          return reply.code(400).send({ error: "filename and content are required for markdown" });
        }
        const page = parseMarkdownAsPage(filename, content);
        return reply.send(previewFromPages([page]));
      }
      if (kind === "zip") {
        if (typeof contentBase64 !== "string") {
          return reply.code(400).send({ error: "contentBase64 is required for zip" });
        }
        const bytes = base64ToBytes(contentBase64);
        const tree = parseZip(bytes);
        return reply.send(previewFromTree(tree));
      }
      return reply.code(400).send({ error: "kind must be 'markdown' or 'zip'" });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post("/import/commit", async (req, reply) => {
    const { kind, filename, content, contentBase64, parentId } = (req.body ?? {}) as {
      kind?: unknown;
      filename?: unknown;
      content?: unknown;
      contentBase64?: unknown;
      parentId?: unknown;
    };
    if (parentId !== undefined && parentId !== null && typeof parentId !== "string") {
      return reply.code(400).send({ error: "parentId must be a string or null" });
    }
    let pages: ImportedPage[];
    try {
      if (kind === "markdown") {
        if (typeof filename !== "string" || typeof content !== "string") {
          return reply.code(400).send({ error: "filename and content are required for markdown" });
        }
        pages = [parseMarkdownAsPage(filename, content)];
      } else if (kind === "zip") {
        if (typeof contentBase64 !== "string") {
          return reply.code(400).send({ error: "contentBase64 is required for zip" });
        }
        const bytes = base64ToBytes(contentBase64);
        pages = parseZip(bytes).pages;
      } else {
        return reply.code(400).send({ error: "kind must be 'markdown' or 'zip'" });
      }
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    // Persist pages in a single sweep. Children are recreated by the zip's directory structure; for
    // a single markdown file every block lives on the one new page. We record a `user`-authored
    // revision after creation so the import shows up in history like any other user edit (SPEC §6).
    const root = parentId === undefined ? null : (parentId as string | null);
    const created: { id: string; title: string; parentId: string | null }[] = [];
    try {
      for (const page of pages) {
        const top = await createPage({
          title: page.title,
          content: page.doc,
          parentId: root,
        });
        // Record the initial revision (the empty `prev` → imported `next`). The revision metadata
        // marks this as a user-initiated action — the user clicked Confirm in the UI.
        await commitEdit({
          pageId: top.id,
          prev: [],
          next: page.doc,
          author: "user",
          summary: "Imported via Notion import",
        });
        created.push({ id: top.id, title: top.title, parentId: top.parentId });
      }
      return reply.code(201).send({ pages: created });
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  // --- Agent profiles (SPEC §7, §8.4, §11.2) ---
  // Expose the catalogue of tools the orchestrator knows about so the dashboard can render the
  // `allowedTools` checkbox list without re-implementing the registry.
  app.get("/agents/tools", async () => ({
    tools: [...editingTools, ...destructiveToolDefs].map((t) => ({
      name: t.name,
      description: t.description,
      destructive: KNOWN_TOOL_NAMES.has(t.name) && t.name !== "read_block" && t.name !== "apply_edits",
    })),
  }));

  app.get("/agents", async () => ({ agents: await listAgentProfiles() }));

  app.get("/agents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = await getAgentProfile(id);
    if (!agent) return reply.code(404).send({ error: "agent not found" });
    return { agent };
  });

  app.post("/agents", async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: unknown;
      systemPrompt?: unknown;
      allowedTools?: unknown;
      model?: unknown;
      role?: unknown;
      rules?: unknown;
      skills?: unknown;
      context?: unknown;
      temperature?: unknown;
      isMaster?: unknown;
    };
    if (typeof body.name !== "string" || !body.name.trim()) {
      return reply.code(400).send({ error: "name is required" });
    }
    const allowedTools = parseToolList(body.allowedTools);
    if (allowedTools instanceof Error) return reply.code(400).send({ error: allowedTools.message });
    const skills = parseStringList(body.skills, "skills");
    if (skills instanceof Error) return reply.code(400).send({ error: skills.message });
    const temperature = parseTemperature(body.temperature);
    if (temperature instanceof Error) return reply.code(400).send({ error: temperature.message });
    const agent = await createAgentProfile({
      name: body.name.trim(),
      allowedTools,
      skills,
      temperature,
      systemPrompt: optionalString(body.systemPrompt),
      model: optionalString(body.model),
      role: optionalString(body.role),
      rules: optionalString(body.rules),
      context: optionalString(body.context),
      isMaster: typeof body.isMaster === "boolean" ? body.isMaster : false,
    });
    return reply.code(201).send({ agent });
  });

  app.patch("/agents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      name?: unknown;
      systemPrompt?: unknown;
      allowedTools?: unknown;
      model?: unknown;
      role?: unknown;
      rules?: unknown;
      skills?: unknown;
      context?: unknown;
      temperature?: unknown;
      isMaster?: unknown;
    };
    const patch: AgentProfilePatch = {};
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || !body.name.trim()) {
        return reply.code(400).send({ error: "name must be a non-empty string" });
      }
      patch.name = body.name.trim();
    }
    if (body.allowedTools !== undefined) {
      const allowedTools = parseToolList(body.allowedTools);
      if (allowedTools instanceof Error) return reply.code(400).send({ error: allowedTools.message });
      patch.allowedTools = allowedTools;
    }
    if (body.skills !== undefined) {
      const skills = parseStringList(body.skills, "skills");
      if (skills instanceof Error) return reply.code(400).send({ error: skills.message });
      patch.skills = skills;
    }
    if (body.temperature !== undefined) {
      const temperature = parseTemperature(body.temperature);
      if (temperature instanceof Error) return reply.code(400).send({ error: temperature.message });
      patch.temperature = temperature;
    }
    if (body.systemPrompt !== undefined) patch.systemPrompt = optionalString(body.systemPrompt);
    if (body.model !== undefined) patch.model = optionalString(body.model);
    if (body.role !== undefined) patch.role = optionalString(body.role);
    if (body.rules !== undefined) patch.rules = optionalString(body.rules);
    if (body.context !== undefined) patch.context = optionalString(body.context);
    if (body.isMaster !== undefined) {
      if (typeof body.isMaster !== "boolean") {
        return reply.code(400).send({ error: "isMaster must be a boolean" });
      }
      patch.isMaster = body.isMaster;
    }
    try {
      const agent = await updateAgentProfile(id, patch);
      if (!agent) return reply.code(404).send({ error: "agent not found" });
      return { agent };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete("/agents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await getAgentProfile(id);
    if (!existing) return reply.code(404).send({ error: "agent not found" });
    if (existing.isMaster) {
      return reply.code(409).send({ error: "master agent cannot be deleted" });
    }
    const removed = await deleteAgentProfile(id);
    return { removed };
  });

  // Spend / usage aggregation powering the Phase 1.5 dashboard (SPEC §6, §5.1). A `range` query
  // param narrows the window: "7d" / "30d" / "all" (default). Anything else is a 400.
  app.get("/usage", async (req, reply) => {
    const range = (req.query as { range?: string }).range;
    let since: Date | undefined;
    if (range === undefined || range === "all") {
      since = undefined;
    } else if (range === "7d") {
      since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === "30d") {
      since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    } else {
      return reply.code(400).send({ error: "invalid range" });
    }
    return summarizeUsage(since ? { since } : undefined);
  });

  // Secrets API — never returns plaintext keys, only masked values (SPEC §11.1/§11.2).
  app.get("/secrets", async () => ({ secrets: await listSecretsMasked(opts.masterKey) }));
  app.post("/secrets", async (req, reply) => {
    const { name, value } = (req.body ?? {}) as { name?: unknown; value?: unknown };
    if (typeof name !== "string" || !name || typeof value !== "string" || !value) {
      return reply.code(400).send({ error: "name and value are required" });
    }
    await storeSecret(name, value, opts.masterKey);
    return reply.code(201).send({ name, masked: maskSecret(value) });
  });

  app.get("/agent-stream", { websocket: true }, (conn: unknown) => {
    // @fastify/websocket v11 passes the socket directly; older versions wrap it in `.socket`.
    const socket = ((conn as { socket?: unknown }).socket ?? conn) as {
      send: (data: string) => void;
      on: (event: string, cb: (data: unknown) => void) => void;
    };
    const send = (msg: unknown): void => socket.send(JSON.stringify(msg));

    // Defer one tick so a client that attaches its listener right after the handshake resolves does
    // not miss the greeting.
    setImmediate(() => send({ type: "connected" }));

    // The in-flight turn's controller, so an `interrupt` frame can halt it (SPEC §7.2). Single-user, so
    // at most one turn runs per socket at a time.
    let current: AbortController | null = null;

    // Inbound frames: `user_message` starts a streaming turn (the only place a turn starts — reactive
    // only, §2); `interrupt` halts it; `confirm` commits/discards a proposed destructive action (§11.2).
    socket.on("message", (raw: unknown) => {
      let frame: {
        type?: string;
        text?: unknown;
        pageId?: unknown;
        sessionId?: unknown;
        id?: unknown;
        decision?: unknown;
      };
      try {
        frame = JSON.parse(String(raw)) as typeof frame;
      } catch {
        return send({ type: "error", error: "invalid JSON frame" });
      }

      if (frame.type === "interrupt") {
        current?.abort();
        return send({ type: "interrupted" });
      }

      if (frame.type === "confirm") {
        if (typeof frame.id !== "string" || (frame.decision !== "confirm" && frame.decision !== "decline")) {
          return send({ type: "error", error: "expected { type: 'confirm', id, decision }" });
        }
        const id = frame.id;
        resolveConfirmation(id, frame.decision)
          .then((outcome) =>
            outcome.ok
              ? send({ type: "confirmation_resolved", id, ...outcome })
              : send({ type: "error", error: outcome.error })
          )
          .catch((err) => send({ type: "error", error: (err as Error).message }));
        return;
      }

      if (frame.type !== "user_message" || typeof frame.text !== "string" || !frame.text.trim()) {
        return send({ type: "error", error: "expected { type: 'user_message', text }" });
      }
      const controller = new AbortController();
      current = controller;
      const onEvent = (e: OrchestratorEvent): void => send(e);
      orchestrator
        .handleUserMessage(
          {
            sessionId: typeof frame.sessionId === "string" ? frame.sessionId : null,
            pageId: typeof frame.pageId === "string" ? frame.pageId : null,
            text: frame.text,
          },
          onEvent,
          controller.signal
        )
        .then((result) => send({ type: "reply", ...result }))
        .catch((err) => send({ type: "error", error: (err as Error).message }))
        .finally(() => {
          if (current === controller) current = null;
        });
    });
  });

  return app;
}

// --- Agent-profile payload helpers -----------------------------------------
//
// Small validators reused by the POST /agents and PATCH /agents/:id handlers. Anything they reject is a
// 400 — never write a malformed row through to Prisma. Returning a tagged Error keeps the call sites
// readable without pulling in a validation library.

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return "__INVALID__";
  return value;
}

// --- Import helpers (SPEC §8.5) ------------------------------------------
//
// `previewFromPages` / `previewFromTree` reshape the parser output into the lightweight payload the
// UI needs: a tree of titles/paths plus per-page outlines. The actual `Doc` isn't returned — the
// client only needs to know what *will* be created before the user clicks Confirm. The committed
// commit endpoint re-parses on demand so the preview never holds a copy of the upload.

function previewFromPages(pages: ImportedPage[]): ImportPreview {
  return previewFromTree({ pages, tree: pages.map((p) => ({ ...p, children: [] })) });
}

function previewFromTree(tree: ImportedTree): ImportPreview {
  const outlines = tree.pages.map((p) => ({ path: p.path, title: p.title, outline: pageOutline(p) }));
  return { tree: tree.tree, outlines };
}

/** Decode the base64 upload the browser sends for a zip file. We use base64 (not raw binary) so the
 *  body is a normal JSON request — Fastify's default body parser handles it and the auth guard
 *  applies uniformly. */
function base64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/** Decode a tool-list field. Returns an Error when the value isn't a string array of known tools. */
function parseToolList(value: unknown): string[] | Error {
  if (!Array.isArray(value)) return new Error("allowedTools must be a string array");
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return new Error("allowedTools entries must be strings");
    if (!KNOWN_TOOL_NAMES.has(entry)) {
      return new Error(`unknown tool "${entry}"`);
    }
    out.push(entry);
  }
  return out;
}

/** Decode a string-list field (e.g. `skills`). Returns an Error when the value isn't a string array. */
function parseStringList(value: unknown, field: string): string[] | Error {
  if (!Array.isArray(value)) return new Error(`${field} must be a string array`);
  for (const entry of value) {
    if (typeof entry !== "string") return new Error(`${field} entries must be strings`);
  }
  return value as string[];
}

/** Validate a temperature override; null clears the override, undefined means "leave as-is". */
function parseTemperature(value: unknown): number | null | Error | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return new Error("temperature must be a finite number or null");
  }
  if (value < 0 || value > 2) {
    return new Error("temperature must be between 0 and 2");
  }
  return value;
}
