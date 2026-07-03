// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Resolve a proposed destructive action exactly once (SPEC §11.2). This is the single place that commits
// or discards a `PendingAction`, shared by the REST route (`POST /confirmations/:id`) and the live chat
// WebSocket (`confirm` frame) so both paths have identical semantics: execute-then-resolve on confirm, and
// a 409 if the action is missing or already resolved (never a double execution).
import { getPending, resolvePending } from "../confirmationRepo.js";
import { executeDestructive } from "./destructiveTools.js";

export type ConfirmationDecision = "confirm" | "decline";

export type ConfirmationResult =
  | { ok: true; status: "confirmed"; result: Record<string, unknown> }
  | { ok: true; status: "declined" }
  | { ok: false; code: 409; error: string };

/** Commit (`confirm`) or discard (`decline`) a pending destructive action. */
export async function resolveConfirmation(
  id: string,
  decision: ConfirmationDecision
): Promise<ConfirmationResult> {
  const pending = await getPending(id);
  if (!pending || pending.status !== "pending") {
    return { ok: false, code: 409, error: "confirmation is missing or already resolved" };
  }

  if (decision === "decline") {
    await resolvePending(id, "declined");
    return { ok: true, status: "declined" };
  }

  // Execute first, then mark resolved — resolvePending guards against a concurrent double-commit.
  const result = await executeDestructive(pending.tool, pending.args);
  const resolved = await resolvePending(id, "confirmed");
  if (!resolved) return { ok: false, code: 409, error: "confirmation was already resolved" };
  return { ok: true, status: "confirmed", result };
}
