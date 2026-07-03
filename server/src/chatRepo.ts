// SPDX-License-Identifier: AGPL-3.0-or-later
// Chat session + message persistence (SPEC §6, §8.2). Every user request and agent reply is stored on a
// session, so each model turn is attributable to a user request (§2). `pageId == null` is the main-page
// (master) session; a set pageId scopes it to a page.
import type { ChatSession, Message } from "@prisma/client";
import { prisma } from "./db.js";

export async function createSession(input: { pageId?: string | null } = {}): Promise<ChatSession> {
  return prisma.chatSession.create({ data: { pageId: input.pageId ?? null } });
}

export async function getSession(id: string): Promise<ChatSession | null> {
  return prisma.chatSession.findUnique({ where: { id } });
}

/** Return the given session, or create a fresh one when `sessionId` is missing/unknown. */
export async function ensureSession(
  sessionId?: string | null,
  pageId?: string | null
): Promise<ChatSession> {
  if (sessionId) {
    const existing = await prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (existing) return existing;
  }
  return createSession({ pageId });
}

export async function addMessage(input: {
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  agentProfileId?: string | null;
  /** JSON-encoded audit trail of tool calls executed in this turn (SPEC §11.2). */
  toolCalls?: string | null;
}): Promise<Message> {
  return prisma.message.create({
    data: {
      sessionId: input.sessionId,
      role: input.role,
      content: input.content,
      agentProfileId: input.agentProfileId ?? null,
      toolCalls: input.toolCalls ?? null,
    },
  });
}

export async function listMessages(sessionId: string): Promise<Message[]> {
  return prisma.message.findMany({ where: { sessionId }, orderBy: { createdAt: "asc" } });
}
