// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Adapter between the backend's simplified document model and native BlockNote blocks.
//
// The backend stores `Block = { id, type, props?, text?, children? }` (server/src/doc/types.ts): `text` is
// flat plaintext the agent reads in its outline, `type` is a coarse label. BlockNote works in richer blocks
// with styled inline content. We bridge without touching the backend:
//
//   • Saving (BlockNote → Doc): write plaintext to `text` (so the agent outline stays meaningful) AND stash
//     the native block under `props` (`bnType`, `bnProps`, `inline`) so styling/links/any block type round-
//     trip losslessly.
//   • Loading (Doc → BlockNote): if the stash is present and its plaintext still matches `text`, rebuild the
//     exact BlockNote block. If they diverge — an agent edited `text` and never saw our stash — `text` wins
//     and we rebuild a plain block from it. So the agent stays the source of truth for what it changed.

/** A block as stored by the backend (mirror of server/src/doc/types.ts `Block`). */
export interface DocBlock {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  text?: string;
  children?: DocBlock[];
}
export type Doc = DocBlock[];

/** Minimal structural view of a BlockNote block / inline node — avoids wrestling BlockNote's generics. */
interface BNInline {
  type: string;
  text?: string;
  styles?: Record<string, unknown>;
  href?: string;
  content?: BNInline[];
}
export interface BNBlock {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: BNBlock[];
}

// Coarse type labels the agent/outline uses ↔ BlockNote block types.
const BN_TO_DOC: Record<string, string> = {
  paragraph: "paragraph",
  bulletListItem: "bullet",
  numberedListItem: "numbered",
  checkListItem: "checklist",
  quote: "quote",
  codeBlock: "code",
};
const DOC_TO_BN: Record<string, string> = {
  paragraph: "paragraph",
  bullet: "bulletListItem",
  numbered: "numberedListItem",
  checklist: "checkListItem",
  quote: "quote",
  code: "codeBlock",
};

function docTypeOf(bn: BNBlock): string {
  if (bn.type === "heading") {
    const level = Number((bn.props as { level?: unknown })?.level ?? 1);
    return `h${level >= 1 && level <= 3 ? level : 1}`;
  }
  return BN_TO_DOC[bn.type] ?? bn.type; // unknown types keep their name; bnType stash restores them exactly
}

/** Flatten BlockNote inline content to plaintext (recurses into links). */
export function inlineToPlain(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as BNInline[])
    .map((node) => {
      if (node.type === "text") return node.text ?? "";
      if (node.type === "link") return inlineToPlain(node.content);
      return "";
    })
    .join("");
}

function plainToInline(text: string | undefined): BNInline[] {
  return text ? [{ type: "text", text, styles: {} }] : [];
}

// --- BlockNote → Doc (save) ----------------------------------------------

export function blockNoteToDoc(blocks: readonly BNBlock[]): Doc {
  return blocks.map((bn) => {
    const text = inlineToPlain(bn.content);
    const props: Record<string, unknown> = {
      bnType: bn.type,
      bnProps: bn.props ?? {},
      inline: Array.isArray(bn.content) ? bn.content : null,
    };
    const block: DocBlock = { id: bn.id, type: docTypeOf(bn), text, props };
    if (bn.children && bn.children.length) block.children = blockNoteToDoc(bn.children);
    return block;
  });
}

// --- Doc → BlockNote (load) ----------------------------------------------

export function docToBlockNote(doc: Doc): BNBlock[] {
  return doc.map((block) => {
    const stash = block.props ?? {};
    const inline = stash.inline as BNInline[] | null | undefined;
    const bnType = stash.bnType as string | undefined;

    // Fidelity path: the saved native block still matches the agent-visible text → rebuild it exactly.
    if (bnType && inline && inlineToPlain(inline) === (block.text ?? "")) {
      return {
        id: block.id,
        type: bnType,
        props: (stash.bnProps as Record<string, unknown>) ?? {},
        content: inline,
        children: block.children ? docToBlockNote(block.children) : undefined,
      };
    }

    // Rebuild from `text` (agent-authored or agent-edited block): coarse type → BlockNote block.
    const { type, props } = fromDocType(block.type);
    return {
      id: block.id,
      type,
      props,
      content: plainToInline(block.text),
      children: block.children ? docToBlockNote(block.children) : undefined,
    };
  });
}

function fromDocType(docType: string): { type: string; props: Record<string, unknown> } {
  const heading = /^h([1-3])$/.exec(docType);
  if (heading) return { type: "heading", props: { level: Number(heading[1]) } };
  return { type: DOC_TO_BN[docType] ?? "paragraph", props: {} };
}
