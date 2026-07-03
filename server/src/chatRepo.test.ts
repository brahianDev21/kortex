// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — chat session + message persistence.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import {
  createSession,
  getSession,
  ensureSession,
  addMessage,
  listMessages,
} from "./chatRepo.js";

beforeEach(async () => {
  await prisma.message.deleteMany();
  await prisma.chatSession.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("chatRepo", () => {
  it("creates and reads a session", async () => {
    const session = await createSession({ pageId: "page_1" });
    expect(session.pageId).toBe("page_1");
    expect((await getSession(session.id))?.id).toBe(session.id);
  });

  it("ensureSession returns the existing session or creates a fresh one", async () => {
    const created = await createSession();
    expect((await ensureSession(created.id)).id).toBe(created.id);

    const fresh = await ensureSession(undefined, "page_2");
    expect(fresh.id).not.toBe(created.id);
    expect(fresh.pageId).toBe("page_2");

    // Unknown id ⇒ new session, not a throw.
    const unknown = await ensureSession("does-not-exist");
    expect(unknown.id).toBeTruthy();
  });

  it("adds and lists messages in chronological order", async () => {
    const session = await createSession();
    await addMessage({ sessionId: session.id, role: "user", content: "hi" });
    await addMessage({
      sessionId: session.id,
      role: "assistant",
      content: "hello",
      agentProfileId: "master",
    });

    const msgs = await listMessages(session.id);
    expect(msgs.map((m) => [m.role, m.content])).toEqual([
      ["user", "hi"],
      ["assistant", "hello"],
    ]);
    expect(msgs[1]?.agentProfileId).toBe("master");
  });
});
