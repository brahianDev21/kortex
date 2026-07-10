// SPDX-License-Identifier: AGPL-3.0-or-later
// Client for the agent-streaming WebSocket (SPEC §7.2). The backend at `/agent-stream` streams a turn
// live — text deltas, tool calls, agent hand-offs, and confirmation-gated proposals — acks `interrupt`
// frames mid-flight, and resolves `confirm` frames. There is no shared package, so these frame types
// mirror the server's vocabulary (server/src/gateway/types.ts, server/src/agent/orchestrator.ts) by hand.
import { useAuth } from "../state/auth";

/** A tool the model asked to run, as forwarded verbatim from the gateway. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** A destructive action the model proposed and awaits the user to confirm/decline (§11.2). */
export interface PendingConfirmation {
  id: string;
  tool: string;
  args: Record<string, unknown>;
}

/** Frames the server sends. `done`/`usage` fire per model iteration; `reply` is the one terminal frame. */
export type ServerFrame =
  | { type: "connected" }
  /** Fired at the very start of every turn (before the first model call) with the session the
   *  orchestrator has bound this turn to. The client persists it immediately so an errored or
   *  interrupted turn still leaves "Continue" pointing at this same session. */
  | { type: "session"; sessionId: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; toolCall: ToolCall }
  | { type: "usage"; tokensIn: number; tokensOut: number; costUsd: number }
  | { type: "done"; finishReason: string }
  /** A tool's result, emitted right after the gateway runs it. `ok:false` means the result text
   *  starts with "Error: " — rendered as a system bubble so failures don't vanish silently. */
  | { type: "tool_result"; id: string; name: string; ok: boolean; preview: string }
  /** The gateway swapped to a fallback model mid-turn. Currently parsed-only; richer UI later. */
  | { type: "model_fallback"; from: string; to: string; reason: string }
  | { type: "agent_switch"; label: string; pageId: string }
  | { type: "page_created"; pageId: string; title: string }
  | { type: "confirmation_requested"; id: string; tool: string; args: Record<string, unknown> }
  | {
      type: "reply";
      sessionId: string;
      reply: string;
      activeAgent: string;
      routedTo: string | null;
      pendingConfirmations: PendingConfirmation[];
      interrupted: boolean;
      warnings?: string[];
    }
  | { type: "interrupted" }
  | { type: "confirmation_resolved"; id: string; ok: boolean; [k: string]: unknown }
  | { type: "error"; error: string }
  // A synthetic frame the client raises when the socket closes (not sent by the server) so the hook can
  // end an in-flight turn and surface the drop. `clean` is true for a caller-initiated close().
  | { type: "closed"; clean: boolean };

export type ConfirmDecision = "confirm" | "decline";

/** Frames the client sends. `user_message` is the only place a turn starts (reactive only, §2). */
export type ClientFrame =
  | { type: "user_message"; text: string; sessionId?: string | null; pageId?: string | null }
  | { type: "interrupt" }
  | { type: "confirm"; id: string; decision: ConfirmDecision };

/** Same-origin ws(s):// URL for the stream, carrying the token as a query param — WS can't set headers. */
function streamUrl(): string {
  const { protocol, host } = window.location;
  const scheme = protocol === "https:" ? "wss:" : "ws:";
  const token = useAuth.getState().token;
  const qs = token ? `?access_token=${encodeURIComponent(token)}` : "";
  return `${scheme}//${host}/agent-stream${qs}`;
}

/**
 * A thin lifecycle wrapper over one WebSocket. Every inbound frame (plus a synthetic `closed`) is handed
 * to `onFrame`; outbound sends are queued until the socket is OPEN. Single-user, so one client per chat.
 */
export class AgentStreamClient {
  private socket: WebSocket | null = null;
  private outbox: string[] = [];
  private closedByCaller = false;
  private connected = false;

  constructor(private readonly onFrame: (frame: ServerFrame) => void) {}

  /** Open the socket if it isn't already live. Safe to call before every send. */
  ensureOpen(): void {
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.closedByCaller = false;
    this.connected = false;
    const socket = new WebSocket(streamUrl());
    this.socket = socket;

    socket.onopen = () => {
      const queued = this.outbox;
      this.outbox = [];
      for (const raw of queued) socket.send(raw);
    };
    socket.onmessage = (ev) => {
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(ev.data)) as ServerFrame;
      } catch {
        this.onFrame({ type: "error", error: "invalid JSON frame" });
        return;
      }
      if (frame.type === "connected") this.connected = true;
      this.onFrame(frame);
    };
    socket.onclose = () => {
      const clean = this.closedByCaller;
      const everConnected = this.connected;
      this.socket = null;
      this.connected = false;
      this.outbox = [];
      if (clean) return;
      // A close with no prior `connected` greeting means the handshake itself failed (bad/absent token
      // → 401 on upgrade). We can't read the HTTP status from the WS API, so infer it from that.
      if (!everConnected) this.onFrame({ type: "error", error: "connection refused" });
      this.onFrame({ type: "closed", clean: false });
    };
    // `onerror` always precedes `onclose`; let `onclose` do the single reporting so we don't double-emit.
    socket.onerror = () => {};
  }

  send(frame: ClientFrame): void {
    this.ensureOpen();
    const raw = JSON.stringify(frame);
    if (this.socket && this.socket.readyState === WebSocket.OPEN) this.socket.send(raw);
    else this.outbox.push(raw);
  }

  interrupt(): void {
    // Only meaningful for a live socket; don't spin one up just to interrupt nothing.
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: "interrupt" }));
    }
  }

  confirm(id: string, decision: ConfirmDecision): void {
    this.send({ type: "confirm", id, decision });
  }

  close(): void {
    this.closedByCaller = true;
    this.outbox = [];
    this.socket?.close();
    this.socket = null;
  }
}
