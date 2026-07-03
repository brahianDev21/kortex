// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Adapter between the ModelGateway tool loop and the EditController (SPEC §7.1/§7.2). It exposes the
// Milestone-0 tools (`read_block`, `apply_edits`) and routes tool calls to the controller. Guardrail
// and validation failures are returned as an error string (not thrown) so the model can read the
// blocker and recover — making discover-before-edit a rule the model cannot skip.
import { EditController, BatchRejected } from "./editController.js";
import type { ToolCall, ToolDef } from "../gateway/types.js";
import type { BlockOp } from "../doc/types.js";

export const editingTools: ToolDef[] = [
  {
    name: "read_block",
    description:
      "Reveal a block's full real content. You MUST read a block before you may update, delete, or " +
      "move it. Returns the block as JSON.",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "The block id to read." } },
      required: ["id"],
    },
  },
  {
    name: "apply_edits",
    description:
      "Apply a batch of ID-anchored block operations transactionally (all-or-nothing). Ops: " +
      "insert_block, update_block, delete_block, move_block.",
    parameters: {
      type: "object",
      properties: {
        ops: { type: "array", description: "The block operations to apply." },
        summary: { type: "string", description: "One-line summary of the change." },
      },
      required: ["ops"],
    },
  },
];

export function makeToolRunner(
  ctrl: EditController,
  pageId: string
): (call: ToolCall) => Promise<string> {
  return async (call: ToolCall): Promise<string> => {
    try {
      switch (call.name) {
        case "read_block": {
          const id = String(call.arguments.id);
          return JSON.stringify(ctrl.readBlock(id));
        }
        case "apply_edits": {
          const ops = call.arguments.ops as BlockOp[];
          const summary = call.arguments.summary as string | undefined;
          await ctrl.applyBatch(pageId, ops, { summary });
          return "ok";
        }
        default:
          return `Error: unknown tool "${call.name}"`;
      }
    } catch (err) {
      // Guardrail / validation / missing-block failures come back as data the model can act on.
      const message = err instanceof BatchRejected ? err.message : (err as Error).message;
      return `Error: ${message}`;
    }
  };
}
