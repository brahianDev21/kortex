// SPDX-License-Identifier: AGPL-3.0-or-later
// Pending destructive-action persistence (SPEC §11.2). A proposal is created when the model asks for a
// gated tool; it is resolved exactly once by the user (confirm/decline). Persisted so propose and resolve
// are independent requests that survive a reload.
import type { PendingAction } from "@prisma/client";
import { prisma } from "./db.js";

export type ResolvedStatus = "confirmed" | "declined";

/** A pending action with its `args` decoded from JSON. */
export type PendingActionView = Omit<PendingAction, "args"> & { args: Record<string, unknown> };

function toView(row: PendingAction): PendingActionView {
  return { ...row, args: JSON.parse(row.args) as Record<string, unknown> };
}

export async function createPending(input: {
  sessionId?: string | null;
  tool: string;
  args: Record<string, unknown>;
}): Promise<PendingActionView> {
  const row = await prisma.pendingAction.create({
    data: {
      sessionId: input.sessionId ?? null,
      tool: input.tool,
      args: JSON.stringify(input.args ?? {}),
    },
  });
  return toView(row);
}

export async function getPending(id: string): Promise<PendingActionView | null> {
  const row = await prisma.pendingAction.findUnique({ where: { id } });
  return row ? toView(row) : null;
}

/**
 * Transition a still-pending action to confirmed/declined. Returns the updated view, or null if the id
 * is unknown or was already resolved — the caller turns that into a 409 (no double execution).
 */
export async function resolvePending(
  id: string,
  status: ResolvedStatus
): Promise<PendingActionView | null> {
  const result = await prisma.pendingAction.updateMany({
    where: { id, status: "pending" },
    data: { status, resolvedAt: new Date() },
  });
  if (result.count === 0) return null;
  const row = await prisma.pendingAction.findUnique({ where: { id } });
  return row ? toView(row) : null;
}
