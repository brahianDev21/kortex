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
import { getPage } from "../pageRepo.js";
import { getAgentProfile, type AgentProfileView } from "../agentProfileRepo.js";
import { ensureSession, addMessage } from "../chatRepo.js";

/** Streamed to the WS transport: gateway events plus a marker when the master hands off to a page agent. */
export type OrchestratorEvent =
  | StreamEvent
  | { type: "agent_switch"; label: string; pageId: string };

export interface HandleResult {
  sessionId: string;
  reply: string;
  /** The agent that ultimately answered, as a label (e.g. "Finance agent" / "master agent"). */
  activeAgent: string;
  /** The pageId a master turn routed to, if any. */
  routedTo: string | null;
}

interface TurnOutcome {
  reply: string;
  agentProfileId: string;
  label: string;
  routedTo: string | null;
}

/** Default grant for a page that has no explicit AgentProfile — full read/edit, labelled by page title. */
function ephemeralProfile(pageId: string, title: string): AgentProfileView {
  const now = new Date();
  return {
    id: `page:${pageId}`,
    name: title,
    systemPrompt: null,
    allowedTools: ["read_block", "apply_edits"],
    model: null,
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
    onEvent?: (e: OrchestratorEvent) => void
  ): Promise<HandleResult> {
    const session = await ensureSession(input.sessionId, input.pageId);
    await addMessage({ sessionId: session.id, role: "user", content: input.text });

    const outcome = input.pageId
      ? await this.runPageAgentTurn(input.pageId, input.text, onEvent)
      : await this.runMasterTurn(input.text, onEvent);

    await addMessage({
      sessionId: session.id,
      role: "assistant",
      content: outcome.reply,
      agentProfileId: outcome.agentProfileId,
    });

    return {
      sessionId: session.id,
      reply: outcome.reply,
      activeAgent: outcome.label,
      routedTo: outcome.routedTo,
    };
  }

  /** Master turn: answer directly, or invoke a page agent through the route_to_page handoff tool. */
  private async runMasterTurn(
    text: string,
    onEvent?: (e: OrchestratorEvent) => void
  ): Promise<TurnOutcome> {
    const config = await buildMasterConfig();
    let routedTo: string | null = null;

    const toolRunner = async (call: ToolCall): Promise<string> => {
      if (call.name !== "route_to_page") return `Error: unknown tool "${call.name}"`;
      const pageId = String(call.arguments.pageId);
      const instruction = String(call.arguments.instruction ?? text);
      routedTo = pageId;
      onEvent?.({ type: "agent_switch", label: await activeAgentLabel(pageId), pageId });
      const sub = await this.runPageAgentTurn(pageId, instruction, onEvent);
      return sub.reply || "done";
    };

    const messages: ChatMessage[] = [
      { role: "system", content: config.systemPrompt },
      { role: "user", content: text },
    ];
    const result = await this.gateway.runTurn(
      { model: config.model, messages, tools: config.tools, toolRunner, agentProfileId: config.agentProfileId },
      onEvent
    );

    return {
      reply: result.finalText,
      agentProfileId: config.agentProfileId,
      label: config.label,
      routedTo,
    };
  }

  /** Page-agent turn: load the page + its profile and run the edit loop (read_block → apply_edits). */
  private async runPageAgentTurn(
    pageId: string,
    text: string,
    onEvent?: (e: OrchestratorEvent) => void
  ): Promise<TurnOutcome> {
    const page = await getPage(pageId);
    if (!page) throw new Error(`runPageAgentTurn: page "${pageId}" not found`);

    const profile =
      (page.agentProfileId ? await getAgentProfile(page.agentProfileId) : null) ??
      ephemeralProfile(pageId, page.title);

    const ctrl = new EditController({ agentProfileId: profile.id });
    await ctrl.load(pageId);
    ctrl.beginTurn();

    const config = await buildPageAgentConfig(page, profile, ctrl.getDoc());
    const messages: ChatMessage[] = [
      { role: "system", content: config.systemPrompt },
      { role: "user", content: text },
    ];

    // Least privilege enforced AT CALL TIME (SPEC §11.2): a tool the profile did not grant is rejected
    // even if the model requests it — not merely left out of the advertised toolset.
    const allowed = new Set(config.tools.map((t) => t.name));
    const runTool = makeToolRunner(ctrl, pageId);
    const toolRunner = async (call: ToolCall): Promise<string> =>
      allowed.has(call.name)
        ? runTool(call)
        : `Error: tool "${call.name}" is not permitted for this agent.`;

    const result = await this.gateway.runTurn(
      { model: config.model, messages, tools: config.tools, toolRunner, agentProfileId: config.agentProfileId },
      onEvent
    );

    return {
      reply: result.finalText,
      agentProfileId: config.agentProfileId,
      label: config.label,
      routedTo: null,
    };
  }
}

export { MASTER_AGENT_ID };
