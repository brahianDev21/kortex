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
import { commitEdit, listRevisions, reconstructVersion, undo } from "./revisionRepo.js";
import type { Doc } from "./doc/types.js";
import { buildGateway, OPENROUTER_SECRET } from "./gateway/factory.js";
import { OpenRouterProvider } from "./gateway/openRouterProvider.js";
import type { ModelProvider } from "./gateway/types.js";
import { AgentOrchestrator, type OrchestratorEvent } from "./agent/orchestrator.js";
import { activeAgentLabel } from "./agent/agentConfig.js";
import { resolveConfirmation } from "./agent/confirmationService.js";
import { summarizeUsage } from "./usageRepo.js";

export interface BuildOptions {
  /** The stored access-token hash, or null before onboarding generates one. */
  tokenHash: string | null;
  /** Master key used to encrypt/decrypt stored secrets (SPEC §11.1). */
  masterKey: Buffer;
  /** Model provider for chat. Defaults to OpenRouter; tests inject a MockProvider (SPEC §14). */
  provider?: ModelProvider;
}

export async function buildServer(opts: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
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
  app.patch("/workspace", async (req, reply) => {
    const { paletteId, defaultModel, name } = (req.body ?? {}) as {
      paletteId?: unknown;
      defaultModel?: unknown;
      name?: unknown;
    };
    if (paletteId !== undefined && (typeof paletteId !== "string" || !isValidPalette(paletteId))) {
      return reply.code(400).send({ error: `unknown paletteId "${String(paletteId)}"` });
    }
    await updateWorkspace({
      ...(typeof paletteId === "string" ? { paletteId } : {}),
      ...(typeof defaultModel === "string" ? { defaultModel } : {}),
      ...(typeof name === "string" ? { name } : {}),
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
