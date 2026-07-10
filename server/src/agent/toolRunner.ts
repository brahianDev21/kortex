// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Adapter between the ModelGateway tool loop and the EditController (SPEC §7.1/§7.2). It exposes the
// Milestone-0 tools (`read_block`, `apply_edits`) plus the Phase-2 structured-table tools
// (`create_table`, `add_row`, `add_column`, `update_cell`) plus the Phase-2 page-row tools
// (`set_icon`, `link_pages`) — each of which composes into a single `apply_edits` BlockOp (or, for
// `set_icon`, mutates the Page row directly). Guardrail and validation failures are returned as an error
// string (not thrown) so the model can read the blocker and recover — making discover-before-edit a rule
// the model cannot skip.
import { EditController, BatchRejected } from "./editController.js";
import type { ToolCall, ToolDef } from "../gateway/types.js";
import type { BlockOp, TableProps } from "../doc/types.js";
import { getPage, updatePage } from "../pageRepo.js";
import { queryTable, type TableRowFilter } from "../doc/document.js";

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
      "insert_block, update_block, delete_block, move_block, create_table, add_row, add_column, update_cell.",
    parameters: {
      type: "object",
      properties: {
        ops: { type: "array", description: "The block operations to apply." },
        summary: { type: "string", description: "One-line summary of the change." },
      },
      required: ["ops"],
    },
  },
  {
    name: "create_table",
    description:
      "Create a structured table (SPEC §7.1). Anchors it relative to an existing block; the table block " +
      "has no prior read requirement (it is brand new), but the anchor must exist. Omit `anchorId` to " +
      "append to the end of the page — use this when the page is empty. Returns the new table id. Use " +
      "`add_row` / `add_column` after a `read_block` to grow it.",
    parameters: {
      type: "object",
      properties: {
        blockId: { type: "string", description: "Stable id for the new table block." },
        anchorId: {
          type: "string",
          description:
            "Existing block id to anchor the new table next to. Omit to append to the end of the page — " +
            "use this when the page is empty.",
        },
        position: { type: "string", enum: ["before", "after"], description: "Place relative to anchor." },
        columns: {
          type: "array",
          description: "Column definitions as { id, name } objects.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
            },
            required: ["id", "name"],
          },
        },
        rows: {
          type: "array",
          description: "Optional initial rows as { id, cells } objects.",
          items: { type: "object" },
        },
        summary: { type: "string", description: "One-line summary of the change." },
      },
      required: ["blockId", "position", "columns"],
    },
  },
  {
    name: "add_row",
    description:
      "Append a row to an existing table. The table must have been `read_block`-ed this turn " +
      "(discover-before-edit). Cells are keyed by column id; unknown columns are ignored.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "The table block id." },
        cells: {
          type: "object",
          description: "Cells keyed by column id (e.g. { colA: 'value' }).",
          additionalProperties: { type: "string" },
        },
      },
      required: ["id", "cells"],
    },
  },
  {
    name: "add_column",
    description:
      "Append a column to an existing table. The table must have been `read_block`-ed this turn. " +
      "Existing rows get an empty cell for the new column.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "The table block id." },
        name: { type: "string", description: "Human-readable column name." },
      },
      required: ["id", "name"],
    },
  },
  {
    name: "update_cell",
    description:
      "Update a single cell by tableId + rowId + columnId. The table must have been `read_block`-ed " +
      "this turn. Use `read_block` first to discover row and column ids.",
    parameters: {
      type: "object",
      properties: {
        tableId: { type: "string", description: "The table block id." },
        rowId: { type: "string", description: "The row id (from `read_block`)." },
        columnId: { type: "string", description: "The column id (from `read_block`)." },
        value: { type: "string", description: "The new cell value." },
      },
      required: ["tableId", "rowId", "columnId", "value"],
    },
  },
  {
    name: "query_table",
    description:
      "Read-only filter over a structured table (SPEC §7.1). Returns the table's columns and the rows " +
      "matching the optional filter as JSON. Does NOT require a prior `read_block` (it is a read tool) and " +
      "writes no PageRevision. Use this to answer 'which rows have …?' questions without making the model " +
      "drag the whole table through context.",
    parameters: {
      type: "object",
      properties: {
        tableId: { type: "string", description: "The table block id." },
        filter: {
          type: "object",
          description:
            "Optional row filter — `equals` is exact (case-insensitive), `contains` is substring (case-insensitive).",
          properties: {
            columnId: { type: "string", description: "Column id to filter on (must exist)." },
            op: { type: "string", enum: ["equals", "contains"], description: "Comparison operator." },
            value: { type: "string", description: "Value to compare against." },
          },
          required: ["columnId", "op", "value"],
        },
      },
      required: ["tableId"],
    },
  },
  {
    name: "create_subpage",
    description:
      "Create a new page nested under this page. Dispatched by the orchestrator, not this runner — " +
      "listed here only so it's part of the least-privilege toolset and the AgentManager tool catalogue.",
    parameters: {
      type: "object",
      properties: { title: { type: "string", description: "The new subpage's title." } },
      required: ["title"],
    },
  },
  {
    name: "set_icon",
    description:
      "Set this page's icon (a short emoji or character). The icon lives on the Page row, not in the " +
      "block document, so it writes no PageRevision. Use this to give a page a visual identity in the " +
      "tree without disturbing its content.",
    parameters: {
      type: "object",
      properties: {
        icon: { type: "string", description: "A non-empty emoji or character to use as the page icon." },
      },
      required: ["icon"],
    },
  },
  {
    name: "link_pages",
    description:
      "Insert a `pageLink` block in THIS page that links to another existing page. The block is brand " +
      "new so no discover-before-edit read is required, but if you pass an `anchorId` it must exist or " +
      "the whole batch is rejected. Omit `anchorId`/`position` to append to the end of the root.",
    parameters: {
      type: "object",
      properties: {
        targetPageId: {
          type: "string",
          description: "Id of the page to link to (must exist; the title is resolved server-side).",
        },
        anchorId: {
          type: "string",
          description: "Existing block id to anchor the link next to. Omit to append to root.",
        },
        position: { type: "string", enum: ["before", "after"], description: "Place relative to anchor." },
      },
      required: ["targetPageId"],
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
        case "create_table": {
          const blockId = String(call.arguments.blockId);
          // `anchorId` is OPTIONAL — omit it to append to an empty page (root anchor). Pass `null`
          // through as `null`; do NOT coerce `undefined`/`missing` to the string "undefined".
          const rawAnchor = call.arguments.anchorId;
          const anchorId: string | null = typeof rawAnchor === "string" ? rawAnchor : null;
          const rawPosition = call.arguments.position;
          const position: "before" | "after" = rawPosition === "before" ? "before" : "after";
          const columns = call.arguments.columns as TableProps["columns"];
          const rows = (call.arguments.rows as TableProps["rows"] | undefined) ?? [];
          const summary = call.arguments.summary as string | undefined;
          const op: BlockOp = {
            kind: "create_table",
            blockId,
            anchorId,
            position,
            props: { columns, rows },
          };
          await ctrl.applyBatch(pageId, [op], { summary });
          return JSON.stringify({ tableId: blockId });
        }
        case "add_row": {
          const id = String(call.arguments.id);
          const cells = call.arguments.cells as Record<string, string>;
          await ctrl.applyBatch(pageId, [{ kind: "add_row", id, cells }]);
          return "ok";
        }
        case "add_column": {
          const id = String(call.arguments.id);
          const name = String(call.arguments.name);
          await ctrl.applyBatch(pageId, [{ kind: "add_column", id, name }]);
          return "ok";
        }
        case "update_cell": {
          const tableId = String(call.arguments.tableId);
          const rowId = String(call.arguments.rowId);
          const columnId = String(call.arguments.columnId);
          const value = String(call.arguments.value);
          await ctrl.applyBatch(pageId, [{ kind: "update_cell", tableId, rowId, columnId, value }]);
          return "ok";
        }
        case "query_table": {
          // Read-only — runs against the live in-memory doc and returns JSON. No discover-before-edit
          // requirement (matches `read_block`), no PageRevision, no destructive flag. The helper throws
          // for missing blocks / non-tables / unknown columns; the catch below turns those into the same
          // `Error: …` string shape every other tool returns, so the model can recover uniformly.
          const tableId = String(call.arguments.tableId);
          const rawFilter = call.arguments.filter;
          const filter: TableRowFilter | undefined =
            rawFilter && typeof rawFilter === "object"
              ? {
                  columnId: String((rawFilter as { columnId: unknown }).columnId),
                  op:
                    (rawFilter as { op: unknown }).op === "equals" ||
                    (rawFilter as { op: unknown }).op === "contains"
                      ? ((rawFilter as { op: "equals" | "contains" }).op)
                      : "equals",
                  value: String((rawFilter as { value: unknown }).value),
                }
              : undefined;
          const result = queryTable(ctrl.getDoc(), tableId, filter);
          return JSON.stringify(result);
        }
        case "set_icon": {
          // Page-row mutation, NOT a block op — no PageRevision, no discover-before-edit requirement.
          const rawIcon = call.arguments.icon;
          if (typeof rawIcon !== "string" || rawIcon.length === 0) {
            return `Error: set_icon: "icon" must be a non-empty string`;
          }
          await updatePage(pageId, { icon: rawIcon });
          return JSON.stringify({ icon: rawIcon });
        }
        case "link_pages": {
          // Resolve the target's title BEFORE composing the block — a missing target page is a model
          // mistake, not a transient DB state, so we want a plain Error string the model can fix.
          const targetPageId = String(call.arguments.targetPageId);
          const target = await getPage(targetPageId);
          if (!target) return `Error: link_pages: page "${targetPageId}" not found`;
          // `anchorId` is OPTIONAL — null addresses the document root (used to append to an empty page).
          // Pass through `null`; do NOT coerce `undefined`/missing to the string "undefined".
          const rawAnchor = call.arguments.anchorId;
          const anchorId: string | null = typeof rawAnchor === "string" ? rawAnchor : null;
          const rawPosition = call.arguments.position;
          const position: "before" | "after" = rawPosition === "before" ? "before" : "after";
          // Mirrors the `create_subpage` pageLink shape (see orchestrator.ts): same id convention,
          // `text` mirrors the title so the outline summarizes as the page's name.
          const block = {
            id: `${targetPageId}__link`,
            type: "pageLink",
            text: target.title,
            props: { pageId: targetPageId, title: target.title },
          };
          await ctrl.applyBatch(
            pageId,
            [{ kind: "insert_block", anchorId, position, block }],
            { summary: `link to "${target.title}"` }
          );
          return JSON.stringify({ blockId: block.id, targetPageId });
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
