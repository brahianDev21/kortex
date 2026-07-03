// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test — pending destructive-action persistence (SPEC §11.2).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "./db.js";
import { createPending, getPending, resolvePending } from "./confirmationRepo.js";

beforeEach(async () => {
  await prisma.pendingAction.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("confirmationRepo", () => {
  it("creates a pending action and decodes its args", async () => {
    const pa = await createPending({ tool: "delete_page", args: { pageId: "p1" } });
    expect(pa.status).toBe("pending");
    expect(pa.args).toEqual({ pageId: "p1" });
    expect((await getPending(pa.id))?.args).toEqual({ pageId: "p1" });
  });

  it("resolves a pending action exactly once", async () => {
    const pa = await createPending({ tool: "delete_page", args: {} });
    const first = await resolvePending(pa.id, "confirmed");
    expect(first?.status).toBe("confirmed");
    expect(first?.resolvedAt).toBeInstanceOf(Date);

    // Second resolve is rejected (null) — no double execution.
    expect(await resolvePending(pa.id, "declined")).toBeNull();
    expect((await getPending(pa.id))?.status).toBe("confirmed");
  });

  it("returns null for an unknown id", async () => {
    expect(await getPending("nope")).toBeNull();
    expect(await resolvePending("nope", "confirmed")).toBeNull();
  });
});
