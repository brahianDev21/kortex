// SPDX-License-Identifier: AGPL-3.0-or-later
//
// EditController — the agent-document editing contract (SPEC §7.2). It holds one page-editing session
// and enforces:
//   • progressive disclosure: the agent sees an ID-annotated outline, and must `read_block` a block
//     before it may edit it;
//   • discover-before-edit guardrail: update/delete/move on a block not read THIS turn is rejected;
//   • transactional apply: a batch validates fully or not at all, then persists Page.content + exactly
//     one PageRevision in a single DB transaction;
//   • section lock + interrupt: while the agent edits a section it is read-only for the user; interrupt
//     halts the loop and releases the lock (apply is atomic, so there is never partial state).
import { prisma } from "../db.js";
import {
  buildOutline,
  findBlock,
  readBlock,
  insertBlock,
  updateBlock,
  deleteBlock,
  moveBlock,
  buildTableBlock,
  addRow,
  addColumn,
  updateCell,
} from "../doc/document.js";
import type { Block, BlockOp, Doc, OutlineEntry } from "../doc/types.js";
import { commitEdit } from "../revisionRepo.js";

export class BatchRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BatchRejected";
  }
}

export interface EditControllerOptions {
  agentProfileId?: string | null;
}

export class EditController {
  private doc: Doc = [];
  private readThisTurn = new Set<string>();
  private lockedIds: Set<string> | null = null;
  private lockedRoot: string | null = null;
  private _interrupted = false;

  constructor(private readonly opts: EditControllerOptions = {}) {}

  loadDoc(doc: Doc): void {
    this.doc = structuredClone(doc);
  }

  async load(pageId: string): Promise<void> {
    const page = await prisma.page.findUnique({ where: { id: pageId } });
    if (!page) throw new Error(`load: page "${pageId}" not found`);
    this.doc = JSON.parse(page.content) as Doc;
  }

  getDoc(): Doc {
    return structuredClone(this.doc);
  }

  /** Start a new agent turn — read permissions do not carry across turns (SPEC §7.2). */
  beginTurn(): void {
    this.readThisTurn.clear();
  }

  getOutline(): OutlineEntry[] {
    return buildOutline(this.doc);
  }

  /** The "zoom in": reveal a block's full content and mark it readable for edits this turn. */
  readBlock(id: string): Block {
    const block = readBlock(this.doc, id);
    // A miss is almost always the model reaching for a block that doesn't exist yet (e.g. it guessed an
    // id on an empty page). Instead of a dead-end "not found", return a message that points at the right
    // move: `read_block` is only for editing EXISTING blocks — new content needs no prior read. This
    // string is surfaced to the model (toolRunner wraps it as `Error: …`) so it can self-correct in-turn.
    if (!block) throw new Error(this.notFoundHint(id));
    this.readThisTurn.add(id);
    return structuredClone(block);
  }

  /** Recovery hint for a `read_block` miss — lists the real ids (or says the page is empty) and reminds
   *  the model that adding NEW content needs no read. */
  private notFoundHint(id: string): string {
    const outline = buildOutline(this.doc);
    const base = `read_block: block "${id}" not found`;
    if (outline.length === 0) {
      return (
        `${base} — this page is empty (no blocks yet). You don't need to read anything to add content: ` +
        `create a table with create_table (omit anchorId), or insert with apply_edits using ` +
        `anchorId: null. read_block is only for editing blocks that already exist.`
      );
    }
    const ids = outline.map((e) => e.id).join(", ");
    return (
      `${base}. Existing block ids: ${ids}. To add NEW content you don't need read_block — insert with ` +
      `apply_edits (anchorId: an existing id, or null for the page root). read_block is required only ` +
      `before you update, delete, or move an existing block.`
    );
  }

  /** Returns an error string if the op is invalid (missing target/anchor or unread edit), else null. */
  validateOp(op: BlockOp): string | null {
    if (op.kind === "update_block" || op.kind === "delete_block" || op.kind === "move_block") {
      if (!findBlock(this.doc, op.id)) return `block "${op.id}" not found`;
      if (!this.readThisTurn.has(op.id)) {
        return `block "${op.id}" was not read this turn; call read_block("${op.id}") first`;
      }
    }
    if (op.kind === "insert_block" || op.kind === "move_block") {
      // `move_block` always requires a real anchor (root-relative moves are out of scope).
      // `insert_block` may use `anchorId: null` to address the document root — used to write into an
      // empty page. In that case the anchor-existence check is skipped; the document helper
      // (insertBlock) resolves `null` to root-append/root-prepend.
      if (op.kind === "move_block") {
        if (!findBlock(this.doc, op.anchorId)) return `anchor block "${op.anchorId}" not found`;
      } else if (op.anchorId !== null && !findBlock(this.doc, op.anchorId)) {
        return `anchor block "${op.anchorId}" not found`;
      }
    }
    // Structured-table ops: `create_table` references an anchor by id (the discover-before-edit guardrail
    // requires the anchor to be readable as any normal insert), but the table block itself is brand new
    // and needs no prior read. `create_table` ALSO accepts `anchorId: null` to write into an empty page
    // (same root-append/prepend semantics as `insert_block`). `add_row` / `add_column` mutate an EXISTING
    // table — they inherit the discover-before-edit rule (read the table once per turn, then it accepts
    // any number of edits).
    if (op.kind === "create_table") {
      if (op.anchorId !== null && !findBlock(this.doc, op.anchorId)) {
        return `anchor block "${op.anchorId}" not found`;
      }
      if (findBlock(this.doc, op.blockId)) return `block "${op.blockId}" already exists`;
    }
    if (op.kind === "add_row" || op.kind === "add_column" || op.kind === "update_cell") {
      const tableId = op.kind === "update_cell" ? op.tableId : op.id;
      const block = findBlock(this.doc, tableId);
      // A table that's being created in this same batch isn't in `this.doc` yet — `preflightCreateTable`
      // marked it readable. Allow it through; applyOps will create it first.
      if (!block && this.readThisTurn.has(tableId)) return null;
      if (!block) return `table "${tableId}" not found`;
      if (block.type !== "table") return `block "${tableId}" is not a table`;
      if (!this.readThisTurn.has(tableId)) {
        return `table "${tableId}" was not read this turn; call read_block("${tableId}") first`;
      }
    }
    return null;
  }

  private applyOps(base: Doc, ops: BlockOp[]): Doc {
    let doc = base;
    let rowSeq = 0;
    let colSeq = 0;
    for (const op of ops) {
      switch (op.kind) {
        case "insert_block":
          doc = insertBlock(doc, { block: op.block, anchorId: op.anchorId, position: op.position });
          break;
        case "update_block":
          doc = updateBlock(doc, op.id, op.patch);
          break;
        case "delete_block":
          doc = deleteBlock(doc, op.id);
          break;
        case "move_block":
          doc = moveBlock(doc, op.id, { anchorId: op.anchorId, position: op.position });
          break;
        case "create_table": {
          const block = buildTableBlock(op.blockId, op.props);
          doc = insertBlock(doc, { block, anchorId: op.anchorId, position: op.position });
          break;
        }
        case "add_row": {
          const rowId = `${op.id}__r${++rowSeq}`;
          doc = this.applyTableOp(() => addRow(doc, op.id, { rowId, cells: op.cells }));
          break;
        }
        case "add_column": {
          const columnId = `${op.id}__c${++colSeq}`;
          doc = this.applyTableOp(() => addColumn(doc, op.id, { columnId, name: op.name }));
          break;
        }
        case "update_cell": {
          doc = this.applyTableOp(() =>
            updateCell(doc, {
              tableId: op.tableId,
              rowId: op.rowId,
              columnId: op.columnId,
              value: op.value,
            })
          );
          break;
        }
      }
    }
    return doc;
  }

  private validateBatch(ops: BlockOp[]): void {
    for (const op of ops) {
      const error = this.validateOp(op);
      if (error) throw new BatchRejected(error);
    }
  }

/**
 * Pre-pass: for each `create_table` op, mark the new blockId as readable for this turn so later ops in
 * the same batch (typically `add_row`) inherit discover-before-edit on the about-to-exist table without
 * the model having to call `read_block` on an id that doesn't exist yet.
 */
private preflightCreateTable(ops: BlockOp[]): void {
  for (const op of ops) {
    if (op.kind === "create_table") this.readThisTurn.add(op.blockId);
  }
}

/** Run a table helper, wrapping any thrown error as BatchRejected so the whole batch is rejected. */
private applyTableOp(fn: () => Doc): Doc {
  try {
    return fn();
  } catch (err) {
    throw new BatchRejected((err as Error).message);
  }
}

  /** Validate + apply a batch in memory (no persistence) — used by non-DB flows and tests. */
  applyBatchInMemory(ops: BlockOp[]): Doc {
    this.preflightCreateTable(ops);
    this.validateBatch(ops);
    this.doc = this.applyOps(this.doc, ops);
    return this.getDoc();
  }

  /**
   * Validate the whole batch, then persist the new content and exactly one reverse-diff PageRevision in a
   * single transaction (via `commitEdit`). On any invalid op the batch is rejected and nothing is written
   * (SPEC §7.2).
   */
  async applyBatch(
    pageId: string,
    ops: BlockOp[],
    meta?: { summary?: string }
  ): Promise<{ revisionId: string }> {
    this.preflightCreateTable(ops);
    this.validateBatch(ops);
    const prevDoc = this.doc;
    const nextDoc = this.applyOps(this.doc, ops);

    const result = await commitEdit({
      pageId,
      prev: prevDoc,
      next: nextDoc,
      author: "agent",
      agentProfileId: this.opts.agentProfileId ?? null,
      summary: meta?.summary ?? null,
    });

    this.doc = nextDoc;
    return result;
  }

  // --- Section lock -------------------------------------------------------

  /** Lock a heading's section (the heading + following content until the next same/higher heading). */
  lockSection(headingId: string): string[] {
    const ids = this.sectionBlockIds(headingId);
    this.lockedIds = new Set(ids);
    this.lockedRoot = headingId;
    return ids;
  }

  isLocked(): boolean {
    return this.lockedIds !== null;
  }

  lockIndicator(): string | null {
    return this.lockedRoot;
  }

  canUserEdit(id: string): boolean {
    return !this.lockedIds?.has(id);
  }

  private sectionBlockIds(headingId: string): string[] {
    const start = this.doc.findIndex((b) => b.id === headingId);
    if (start === -1) return [headingId];
    const level = headingLevel(this.doc[start]!.type);
    const ids: string[] = [];
    for (let i = start; i < this.doc.length; i++) {
      const block = this.doc[i]!;
      if (i > start && headingLevel(block.type) <= level) break; // next same/higher heading ends it
      collectIds(block, ids);
    }
    return ids;
  }

  // --- Interrupt ----------------------------------------------------------

  get interrupted(): boolean {
    return this._interrupted;
  }

  /** Halt the agent and release the section lock. Apply is atomic, so nothing needs rolling back. */
  interrupt(): { rolledBack: boolean } {
    this._interrupted = true;
    this.lockedIds = null;
    this.lockedRoot = null;
    return { rolledBack: false };
  }
}

/** Heading level from a block type ("h1"→1, "h2"→2, ...); non-headings are treated as content. */
function headingLevel(type: string): number {
  const match = /^h([1-6])$/.exec(type);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function collectIds(block: Block, into: string[]): void {
  into.push(block.id);
  for (const child of block.children ?? []) collectIds(child, into);
}
