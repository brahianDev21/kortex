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
  createPage,
  listTree,
  updatePage,
  movePage,
  softDeletePage,
} from "./pageRepo.js";
import { createSubpage, resolveOwnership, type OwnershipChoice } from "./pageOwnership.js";
import { buildGateway } from "./gateway/factory.js";
import { OpenRouterProvider } from "./gateway/openRouterProvider.js";
import type { ModelProvider } from "./gateway/types.js";
import { AgentOrchestrator, type OrchestratorEvent } from "./agent/orchestrator.js";
import { activeAgentLabel } from "./agent/agentConfig.js";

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

    // A `user_message` frame drives one streaming turn; gateway/agent events flow back as they happen,
    // then a final `reply`. This is the only place a turn starts on this socket (reactive-only, §2).
    socket.on("message", (raw: unknown) => {
      let frame: { type?: string; text?: unknown; pageId?: unknown; sessionId?: unknown };
      try {
        frame = JSON.parse(String(raw)) as typeof frame;
      } catch {
        return send({ type: "error", error: "invalid JSON frame" });
      }
      if (frame.type !== "user_message" || typeof frame.text !== "string" || !frame.text.trim()) {
        return send({ type: "error", error: "expected { type: 'user_message', text }" });
      }
      const onEvent = (e: OrchestratorEvent): void => send(e);
      orchestrator
        .handleUserMessage(
          {
            sessionId: typeof frame.sessionId === "string" ? frame.sessionId : null,
            pageId: typeof frame.pageId === "string" ? frame.pageId : null,
            text: frame.text,
          },
          onEvent
        )
        .then((result) => send({ type: "reply", ...result }))
        .catch((err) => send({ type: "error", error: (err as Error).message }));
    });
  });

  return app;
}
