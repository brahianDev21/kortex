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
} from "../doc/document.js";
import type { Block, BlockOp, Doc, OutlineEntry } from "../doc/types.js";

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
    if (!block) throw new Error(`read_block: block "${id}" not found`);
    this.readThisTurn.add(id);
    return structuredClone(block);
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
      if (!findBlock(this.doc, op.anchorId)) return `anchor block "${op.anchorId}" not found`;
    }
    return null;
  }

  private applyOps(base: Doc, ops: BlockOp[]): Doc {
    let doc = base;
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

  /** Validate + apply a batch in memory (no persistence) — used by non-DB flows and tests. */
  applyBatchInMemory(ops: BlockOp[]): Doc {
    this.validateBatch(ops);
    this.doc = this.applyOps(this.doc, ops);
    return this.getDoc();
  }

  /**
   * Validate the whole batch, then persist the new content and exactly one PageRevision in a single
   * transaction. On any invalid op the batch is rejected and nothing is written (SPEC §7.2).
   */
  async applyBatch(
    pageId: string,
    ops: BlockOp[],
    meta?: { summary?: string }
  ): Promise<{ revisionId: string }> {
    this.validateBatch(ops);
    const prevContent = JSON.stringify(this.doc);
    const nextDoc = this.applyOps(this.doc, ops);
    const nextContent = JSON.stringify(nextDoc);

    const [, revision] = await prisma.$transaction([
      prisma.page.update({ where: { id: pageId }, data: { content: nextContent } }),
      prisma.pageRevision.create({
        data: {
          pageId,
          diff: prevContent, // Milestone 0: full-snapshot reverse patch (prior content)
          author: "agent",
          agentProfileId: this.opts.agentProfileId ?? null,
          summary: meta?.summary ?? null,
        },
      }),
    ]);

    this.doc = nextDoc;
    return { revisionId: revision.id };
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
