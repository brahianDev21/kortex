// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Destructive / bulk tools (SPEC §7.1, §11.2). These are irreversible-ish or wide-blast-radius workspace
// operations. The model may only PROPOSE them; the orchestrator refuses to execute them inline and the
// user commits them via POST /confirmations/:id. `executeDestructive` is the committed action, run only
// after confirmation, and it soft-deletes to trash (never a hard delete).
import type { ToolDef } from "../gateway/types.js";
import { softDeletePage, movePage } from "../pageRepo.js";

/** Tool names that are confirmation-gated — proposed by the model, committed by the user (SPEC §11.2). */
export const DESTRUCTIVE_TOOLS = new Set(["delete_page", "bulk_delete", "large_move"]);

export function isDestructive(name: string): boolean {
  return DESTRUCTIVE_TOOLS.has(name);
}

/** Advertised destructive tools; each makes clear it only proposes and needs user confirmation. */
export const destructiveToolDefs: ToolDef[] = [
  {
    name: "delete_page",
    description:
      "Propose deleting a page (soft-delete to trash). This does NOT execute — it asks the user to " +
      "confirm before anything is removed.",
    parameters: {
      type: "object",
      properties: { pageId: { type: "string", description: "The page to delete." } },
      required: ["pageId"],
    },
  },
  {
    name: "bulk_delete",
    description:
      "Propose deleting several pages at once (soft-delete to trash). Requires user confirmation; " +
      "nothing is removed until confirmed.",
    parameters: {
      type: "object",
      properties: {
        pageIds: { type: "array", description: "The ids of the pages to delete." },
      },
      required: ["pageIds"],
    },
  },
  {
    name: "large_move",
    description:
      "Propose moving a page (and its subtree) under a new parent. Requires user confirmation before " +
      "the move is applied.",
    parameters: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "The page to move." },
        parentId: {
          type: "string",
          description: "The new parent id, or null to move it to the top level.",
        },
      },
      required: ["pageId"],
    },
  },
];

/** Run a confirmed destructive action. Reuses the page repo's soft-delete/move helpers (SPEC §6, §11.2). */
export async function executeDestructive(
  tool: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  switch (tool) {
    case "delete_page": {
      const trashed = await softDeletePage(String(args.pageId));
      return { trashed };
    }
    case "bulk_delete": {
      const ids = Array.isArray(args.pageIds) ? (args.pageIds as unknown[]).map(String) : [];
      let trashed = 0;
      for (const id of ids) trashed += await softDeletePage(id);
      return { trashed };
    }
    case "large_move": {
      const parentId = args.parentId == null ? null : String(args.parentId);
      const page = await movePage(String(args.pageId), { parentId });
      return { movedTo: page.parentId };
    }
    default:
      throw new Error(`executeDestructive: "${tool}" is not a destructive tool`);
  }
}
