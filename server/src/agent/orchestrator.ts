// SPDX-License-Identifier: AGPL-3.0-or-later
//
// AgentOrchestrator — "one orchestrator with a swapped configuration + toolset" (SPEC §7). It turns a
// user message into an agent turn: on the main page the master agent answers directly or ROUTES to a
// page agent (via the route_to_page tool); on a page it runs that page's agent over the proven
// EditController edit loop. Every turn is triggered here, only in response to a user message — nothing
// runs on a timer (reactive-only, SPEC §2). The gateway is injected so tests drive it with a MockProvider.
import type { ModelGateway } from "../gateway/modelGateway.js";
import type { ChatMessage, StreamEvent, ToolCall } from "../gateway/types.js";
import { EditController } from "./editController.js";
import { makeToolRunner } from "./toolRunner.js";
import {
  buildMasterConfig,
  buildPageAgentConfig,
  activeAgentLabel,
  MASTER_AGENT_ID,
} from "./agentConfig.js";
import { getPage, createPage } from "../pageRepo.js";
import { createSubpage, resolveOwnership } from "../pageOwnership.js";
import { getAgentProfile, type AgentProfileView } from "../agentProfileRepo.js";
import { ensureSession, addMessage, listMessages } from "../chatRepo.js";
import { isDestructive } from "./destructiveTools.js";
import { createPending } from "../confirmationRepo.js";

/** Streamed to the WS transport: gateway events plus a marker when the master hands off to a page agent.
 *  The `session` frame fires at the very start of every turn — before any model call — so an errored or
 *  interrupted turn still leaves the client with a session id it can continue from (the terminal `reply`
 *  may never arrive, but the server still has to know which session this turn belongs to). */
export type OrchestratorEvent =
  | StreamEvent
  | { type: "agent_switch"; label: string; pageId: string }
  | { type: "confirmation_requested"; id: string; tool: string; args: Record<string, unknown> }
  | { type: "page_created"; pageId: string; title: string }
  | { type: "session"; sessionId: string };

/** A destructive action the model proposed this turn — surfaced to the user to confirm/decline (§11.2). */
export interface PendingConfirmation {
  id: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface HandleResult {
  sessionId: string;
  reply: string;
  /** The agent that ultimately answered, as a label (e.g. "Finance agent" / "master agent"). */
  activeAgent: string;
  /** The pageId a master turn routed to, if any. */
  routedTo: string | null;
  /** Destructive actions awaiting the user's confirmation (SPEC §11.2). */
  pendingConfirmations: PendingConfirmation[];
  /** True when the user interrupted this turn before it finished (SPEC §7.2). */
  interrupted: boolean;
  /** Non-fatal warnings from the gateway (e.g. loop exhaustion, capability skip). */
  warnings: string[];
}

interface TurnOutcome {
  reply: string;
  agentProfileId: string;
  label: string;
  routedTo: string | null;
  interrupted: boolean;
  warnings: string[];
}

/** Per-message state shared across the master turn and any nested page-agent turns it triggers. */
interface TurnContext {
  sessionId: string;
  /** Audit trail: every tool call the agent(s) made this message (SPEC §11.2). */
  audit: ToolCall[];
  /** Destructive proposals raised this message. */
  pending: PendingConfirmation[];
  onEvent?: (e: OrchestratorEvent) => void;
  /** Interrupt signal threaded to the gateway loop; abort halts the turn cleanly (SPEC §7.2). */
  signal?: AbortSignal;
  /**
   * The session's prior turns (already includes the current user message, persisted just before this
   * is loaded) — replayed as real conversational context so a follow-up like "continue with the task"
   * means something to the model, instead of every turn starting from a blank slate.
   */
  history: ChatMessage[];
}

/**
 * `[system, ...history]`, with `text` appended as a trailing user message only if it isn't already the
 * tail of history. History's last entry is normally the current turn's raw user text (§ handleUserMessage
 * fetches it right after persisting that message) — but a master → page handoff calls this with a
 * synthesized `instruction` that can differ from the raw text, and that instruction was never itself
 * persisted, so it needs to be added explicitly or the page agent never sees what it's being asked to do.
 */
function buildMessages(systemPrompt: string, ctx: TurnContext, text: string): ChatMessage[] {
  const lastUser = [...ctx.history].reverse().find((m) => m.role === "user");
  const trailing: ChatMessage[] = lastUser?.content === text ? [] : [{ role: "user", content: text }];
  return [{ role: "system", content: systemPrompt }, ...ctx.history, ...trailing];
}

/** Default grant for a page that has no explicit AgentProfile — full read/edit, labelled by page title.
 *  Includes the structured-table tools so a fresh, unowned page can be asked to "make a table" and gets
 *  the dedicated, empty-page-aware `create_table` tool (which documents the omit-anchorId append) instead
 *  of being forced to hand-roll a table via raw apply_edits ops. `set_icon`/`link_pages` and destructive
 *  tools stay out (least privilege). */
function ephemeralProfile(pageId: string, title: string): AgentProfileView {
  const now = new Date();
  return {
    id: `page:${pageId}`,
    name: title,
    systemPrompt: null,
    allowedTools: [
      "read_block",
      "apply_edits",
      "create_table",
      "add_row",
      "add_column",
      "update_cell",
      "query_table",
      "create_subpage",
    ],
    model: null,
    role: null,
    rules: null,
    skills: [],
    context: null,
    temperature: null,
    isMaster: false,
    createdAt: now,
    updatedAt: now,
  };
}

export class AgentOrchestrator {
  constructor(private readonly gateway: ModelGateway) {}

  /**
   * Handle one user message. Persists the user + assistant messages so every model turn is attributable
   * to a request in the session (SPEC §2). Routes to the page agent when `pageId` is set, else the master.
   */
  async handleUserMessage(
    input: { sessionId?: string | null; pageId?: string | null; text: string },
    onEvent?: (e: OrchestratorEvent) => void,
    signal?: AbortSignal
  ): Promise<HandleResult> {
    const session = await ensureSession(input.sessionId, input.pageId);
    // Tell the client the session id IMMEDIATELY — before the model call, the tool loop, anything else.
    // A turn that errors / hangs before its terminal `reply` never gets a chance to ship the id via
    // the reply payload, so this is the only frame that lets "Continue" reach the existing session
    // after a drop. Fire it even on a re-attached session: the client's stored id still wins on its end.
    onEvent?.({ type: "session", sessionId: session.id });
    await addMessage({ sessionId: session.id, role: "user", content: input.text });
    // Fetched AFTER persisting the user's message, so its last entry is already this turn's message —
    // callers build `messages` as `[system, ...history]` with no separate trailing user message needed.
    const history: ChatMessage[] = (await listMessages(session.id)).map((m) => ({
      role: m.role as ChatMessage["role"],
      content: m.content,
    }));

    const ctx: TurnContext = { sessionId: session.id, audit: [], pending: [], onEvent, signal, history };

    // Wrap the turn in a try/catch so a thrown runTurn (timeout, model error, etc.) is *persisted* on
    // the session BEFORE we rethrow. Without this, the user message at line 124 is written and the
    // assistant row is never created, leaving a dangling turn with no trace. The WS .catch in
    // server.ts then turns the rethrow into an error frame so the UI gets a visible terminal state.
    let outcome: TurnOutcome;
    try {
      outcome = input.pageId
        ? await this.runPageAgentTurn(input.pageId, input.text, ctx)
        : await this.runMasterTurn(input.text, ctx);
    } catch (err) {
      const message = (err as Error).message;
      await addMessage({
        sessionId: session.id,
        role: "assistant",
        content: `Error: ${message}`,
        agentProfileId: null,
        toolCalls: ctx.audit.length ? JSON.stringify(ctx.audit) : null,
      });
      throw err;
    }

    // A turn that produced no model text but raised a warning (e.g. loop exhaustion) would otherwise
    // commit an empty assistant message and leave the user staring at a blank reply. Substitute the
    // warning text so the UI surfaces a plain, visible explanation of what stopped the turn.
    const reply = outcome.reply || (outcome.warnings.length > 0 ? outcome.warnings.join(" ") : outcome.reply);

    // Persist the assistant message even when interrupted, so a halted turn's partial reply + audit
    // are never lost from the session history (SPEC §7.2).
    await addMessage({
      sessionId: session.id,
      role: "assistant",
      content: reply,
      agentProfileId: outcome.agentProfileId,
      toolCalls: ctx.audit.length ? JSON.stringify(ctx.audit) : null,
    });

    return {
      sessionId: session.id,
      reply,
      activeAgent: outcome.label,
      routedTo: outcome.routedTo,
      pendingConfirmations: ctx.pending,
      interrupted: outcome.interrupted,
      warnings: outcome.warnings,
    };
  }

  /** Master turn: answer directly, or invoke a page agent through the route_to_page handoff tool. */
  private async runMasterTurn(text: string, ctx: TurnContext): Promise<TurnOutcome> {
    const config = await buildMasterConfig();
    let routedTo: string | null = null;

    const toolRunner = async (call: ToolCall): Promise<string> => {
      if (call.name === "create_page") {
        const title = String(call.arguments.title ?? "Untitled");
        const parentId = call.arguments.parentId != null ? String(call.arguments.parentId) : undefined;
        let page;
        let ownershipUndecided = false;
        if (parentId) {
          const created = await createSubpage({ title, parentId });
          page = created.page;
          ownershipUndecided = created.ownershipQuestion !== null;
        } else {
          page = await createPage({ title });
        }
        ctx.onEvent?.({ type: "page_created", pageId: page.id, title: page.title });
        return ownershipUndecided
          ? `Created page "${page.title}" (id=${page.id}). Its ownership is undecided — the user can ` +
              "resolve it from the page tree."
          : `Created page "${page.title}" (id=${page.id}).`;
      }
      if (call.name !== "route_to_page") return `Error: unknown tool "${call.name}"`;
      const pageId = String(call.arguments.pageId);
      const instruction = String(call.arguments.instruction ?? text);
      routedTo = pageId;
      ctx.onEvent?.({ type: "agent_switch", label: await activeAgentLabel(pageId), pageId });
      const sub = await this.runPageAgentTurn(pageId, instruction, ctx);
      return sub.reply || "done";
    };

    const messages = buildMessages(config.systemPrompt, ctx, text);
    const result = await this.gateway.runTurn(
      {
        model: config.model,
        fallbackModel: config.fallbackModel,
        messages,
        tools: config.tools,
        toolRunner,
        agentProfileId: config.agentProfileId,
        signal: ctx.signal,
      },
      ctx.onEvent
    );
    ctx.audit.push(...result.toolCalls);

    return {
      reply: result.finalText,
      agentProfileId: config.agentProfileId,
      label: config.label,
      routedTo,
      interrupted: result.interrupted,
      warnings: result.warnings,
    };
  }

  /** Page-agent turn: load the page + its profile and run the edit loop (read_block → apply_edits). */
  private async runPageAgentTurn(
    pageId: string,
    text: string,
    ctx: TurnContext
  ): Promise<TurnOutcome> {
    const page = await getPage(pageId);
    if (!page) throw new Error(`runPageAgentTurn: page "${pageId}" not found`);

    const profile =
      (page.agentProfileId ? await getAgentProfile(page.agentProfileId) : null) ??
      ephemeralProfile(pageId, page.title);

    const ctrl = new EditController({ agentProfileId: profile.id });
    await ctrl.load(pageId);
    ctrl.beginTurn();

    // Interrupt releases any section lock the controller holds (SPEC §7.2). Apply is atomic, so a halted
    // turn never leaves partial document state to roll back.
    ctx.signal?.addEventListener("abort", () => ctrl.interrupt(), { once: true });

    const config = await buildPageAgentConfig(page, profile, ctrl.getDoc());
    const messages = buildMessages(config.systemPrompt, ctx, text);

    const allowed = new Set(config.tools.map((t) => t.name));
    const runTool = makeToolRunner(ctrl, pageId);
    const toolRunner = async (call: ToolCall): Promise<string> => {
      // 1. Least privilege AT CALL TIME (SPEC §11.2): reject an ungranted tool even if the model asks —
      //    not merely left out of the advertised toolset.
      if (!allowed.has(call.name)) {
        return `Error: tool "${call.name}" is not in this agent's allowedTools.`;
      }
      try {
        // 2. Confirmation gate (SPEC §11.2): a destructive tool is PROPOSED, never executed inline. The
        //    user commits it via POST /confirmations/:id.
        if (isDestructive(call.name)) {
          const pending = await createPending({
            sessionId: ctx.sessionId,
            tool: call.name,
            args: call.arguments,
          });
          ctx.pending.push({ id: pending.id, tool: call.name, args: call.arguments });
          // Surface the proposal live so the client can prompt for confirm/decline in-chat (SPEC §11.2).
          ctx.onEvent?.({
            type: "confirmation_requested",
            id: pending.id,
            tool: call.name,
            args: call.arguments,
          });
          return (
            `Proposed "${call.name}" (confirmationId=${pending.id}). NOT executed — awaiting the ` +
            "user's confirmation."
          );
        }
        // 3. A page-scoped tree op: create a subpage under this page, owned by this same agent by
        //    default (this agent IS the natural parent-owner, unlike master's arbitrary-parent case in
        //    runMasterTurn, so there is no ambiguity to ask the user about).
        if (call.name === "create_subpage") {
          const title = String(call.arguments.title ?? "Untitled");
          const created = await createSubpage({ title, parentId: pageId });
          if (created.ownershipQuestion) {
            await resolveOwnership(created.page.id, "parent");
          }
          ctx.onEvent?.({ type: "page_created", pageId: created.page.id, title: created.page.title });
          // Append a `pageLink` block to the parent doc so the new subpage is visible in the body too
          // (not only in the sidebar tree). Uses the root anchor + "after" → page-end append.
          await ctrl.applyBatch(pageId, [
            {
              kind: "insert_block",
              anchorId: null,
              position: "after",
              block: {
                id: `${created.page.id}__link`,
                type: "pageLink",
                // `text` mirrors the title so the block summarizes as its title in the agent outline
                // (see doc/document.ts `summarize`) instead of showing up as an empty row.
                text: created.page.title,
                props: { pageId: created.page.id, title: created.page.title },
              },
            },
          ]);
          return `Created subpage "${created.page.title}" (id=${created.page.id}).`;
        }
        return await runTool(call);
      } catch (err) {
        return `Error: ${(err as Error).message}`;
      }
    };

    const result = await this.gateway.runTurn(
      {
        model: config.model,
        fallbackModel: config.fallbackModel,
        messages,
        tools: config.tools,
        toolRunner,
        agentProfileId: config.agentProfileId,
        signal: ctx.signal,
        ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      },
      ctx.onEvent
    );
    ctx.audit.push(...result.toolCalls);

    return {
      reply: result.finalText,
      agentProfileId: config.agentProfileId,
      label: config.label,
      routedTo: null,
      interrupted: result.interrupted,
      warnings: result.warnings,
    };
  }
}

export { MASTER_AGENT_ID };
