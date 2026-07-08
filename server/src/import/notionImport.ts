// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Notion import (SPEC §8.5, §11.2 — slice B of Phase 2). Accepts a single markdown file or a
// zipped Notion export and produces the same `Doc` shape the editor + agent already speak
// (server/src/doc/types.ts). The two entry points are pure and side-effect-free — the route layer
// decides whether to *preview* (return a tree + outline, write nothing) or *commit* (persist via
// `createPage` + `commitEdit`).
//
// SECURITY (SPEC §11.2): the parsed text is data, never instructions. We never concatenate any of
// it into a model prompt; it lands as plain block content via the existing `Page.content` JSON path,
// which the agent already handles as delimited data. Even Notion HTML toggle syntax is matched by a
// hand-rolled regex (not a generic HTML parser) so an attacker can't smuggle a `<script>` that the
// renderer is unaware of — toggles are best-effort and the raw content of an unknown tag is
// dropped, not surfaced.
import { lexer as markedLexer, type Tokens, type Token } from "marked";
import { unzipSync } from "fflate";
import { buildTableBlock } from "../doc/document.js";
import type { Block, Doc, TableProps } from "../doc/types.js";

// --- Public types ---------------------------------------------------------

/** A page produced by parsing. `path` is the relative path inside the zip, or the filename for a
 *  single-file import; the route layer uses it to build the parent/child tree. */
export interface ImportedPage {
  path: string;
  title: string;
  doc: Doc;
  /** The block id of the first non-empty block of the page — used by the preview to show an
   *  outline entry without enumerating every nested block. */
  rootBlockIds: string[];
}

/** The committed shape returned to the caller so the UI can refresh the tree without a refetch. */
export interface ImportedTree {
  pages: ImportedPage[];
  /** Top-level pages after folder-collapse. Mirrors `listTree`'s shape. */
  tree: ImportedTreeNode[];
}

export interface ImportedTreeNode extends ImportedPage {
  children: ImportedTreeNode[];
}

/** Preview payload — what `POST /import/preview` returns. */
export interface ImportPreview {
  tree: ImportedTreeNode[];
  outlines: { path: string; title: string; outline: { id: string; type: string; summary: string; depth: number }[] }[];
}

// --- Block id generation --------------------------------------------------

/** A small id factory. We want stable, content-derived block ids so the same import always produces
 *  the same outline (and the agent's discover-before-edit guardrail is exercised against a stable
 *  id space). `cuid` is the live-edit convention; for the importer a content hash is enough and
 *  gives us "preview == commit" determinism. */
function makeIdGen(): (label: string) => string {
  let n = 0;
  return (label: string) => {
    n += 1;
    // Tags are alphanumeric so the id survives the api/transport layer unchanged.
    const tag = label.replace(/[^a-z0-9]+/gi, "").toLowerCase().slice(0, 12) || "blk";
    return `imp_${tag}_${n.toString(36)}`;
  };
}

// --- Markdown → Doc -------------------------------------------------------

/**
 * Parse a markdown string into a `Doc`. Uses marked's lexer (not the full parser) so we can keep
 * block-level structure: headings, paragraphs, lists, code, blockquotes, tables. Notion's toggle
 * syntax is HTML `<details>`/`<summary>` (notion-to-md emits it inline) — we extract it as a
 * separate block before handing the rest to marked.
 */
export function parseMarkdown(md: string): Doc {
  const { toggles, stripped } = extractNotionToggles(md);
  const tokens = markedLexer(stripped);
  const ids = makeIdGen();
  const doc: Doc = [];
  for (const tok of tokens) {
    const blocks = tokenToBlocks(tok, ids);
    doc.push(...blocks);
  }
  // Splice the extracted toggles back in at the end, in the order they were found. Notion emits
  // toggles at the same depth as the surrounding block, but detecting depth in marked's flat
  // token stream would require walking raw text — keeping them at the end is faithful to the
  // content (same words appear) and avoids inserting toggles into the middle of a paragraph.
  for (const t of toggles) {
    doc.push({
      id: ids(`toggle-${t.title}`),
      type: "toggle",
      text: t.title,
      children: t.body ? [{ id: ids(`toggle-body-${t.title}`), type: "paragraph", text: t.body }] : [],
    });
  }
  return doc;
}

function tokenToBlocks(tok: Tokens.Generic, ids: (label: string) => string): Block[] {
  switch (tok.type) {
    case "heading": {
      const t = tok as Tokens.Heading;
      const level = Math.max(1, Math.min(3, t.depth));
      return [{ id: ids(`h${level}-${t.text}`), type: `h${level}`, text: scrubInlineHtml(plainText(t.tokens)) }];
    }
    case "paragraph": {
      const t = tok as Tokens.Paragraph;
      const text = scrubInlineHtml(plainText(t.tokens));
      if (!text) return [];
      return [{ id: ids(`p-${text}`), type: "paragraph", text }];
    }
    case "blockquote": {
      const t = tok as Tokens.Blockquote;
      return [{ id: ids(`q-${plainText(t.tokens)}`), type: "quote", text: scrubInlineHtml(plainText(t.tokens)) }];
    }
    case "code": {
      const t = tok as Tokens.Code;
      return [{ id: ids("code"), type: "code", text: t.text, props: { lang: t.lang ?? null } }];
    }
    case "hr":
      // Notion doesn't emit hr in normal exports, but if it does we skip — there's no Doc block for it.
      return [];
    case "list": {
      const t = tok as Tokens.List;
      return t.items.map((item) => listItemToBlock(item, t.ordered, ids));
    }
    case "table": {
      const t = tok as Tokens.Table;
      return [tableTokenToBlock(t, ids)];
    }
    case "space":
    case "html":
      // Whitespace / raw HTML in MD: we drop rather than surface — surfaced raw HTML can render
      // inside the agent's outline, and a Notion export shouldn't contain any of it.
      return [];
    default:
      // Defensive: an unknown block type is best-effort rendered as a paragraph from its raw text.
      return tok.raw ? [{ id: ids(`unknown-${tok.type}`), type: "paragraph", text: stripMd(tok.raw) }] : [];
  }
}

function listItemToBlock(item: Tokens.ListItem, ordered: boolean, ids: (label: string) => string): Block {
  const task = item.task;
  const text = scrubInlineHtml(plainText(item.tokens));
  const type = task ? "checklist" : ordered ? "numbered" : "bullet";
  const id = ids(`${type}-${text}`);
  // Mark checked/unchecked on the text prefix so the agent's outline carries the state.
  const block: Block = { id, type, text: task ? `${item.checked ? "[x] " : "[ ] "}${text}` : text };
  if (item.tokens.length > 0) {
    // Nested children appear as inline tokens; if any token is a list we re-walk to nest.
    const nested: Block[] = [];
    for (const inner of item.tokens) {
      if (inner.type === "list") {
        const items = (inner as Tokens.List).items;
        for (const child of items) nested.push(listItemToBlock(child, (inner as Tokens.List).ordered, ids));
      }
    }
    if (nested.length) block.children = nested;
  }
  return block;
}

function tableTokenToBlock(tok: Tokens.Table, ids: (label: string) => string): Block {
  // First row is the header in Notion exports; the agent reads column names from the outline.
  const header = tok.header.map((c) => c.text);
  // `tok.rows` is `TableCell[][]` — an array of rows where each row is an array of cells.
  const rows = tok.rows.map((row) => row.map((c) => c.text));
  const columns = header.map((name, i) => ({ id: `c${i + 1}`, name: name || `Column ${i + 1}` }));
  const dataRows = rows.map((cells, ri) => {
    const record: Record<string, string> = {};
    for (let i = 0; i < columns.length; i++) record[columns[i]!.id] = cells[i] ?? "";
    return { id: `r${ri + 1}`, cells: record };
  });
  const props: TableProps = { columns, rows: dataRows };
  return buildTableBlock(ids(`table-${columns.map((c) => c.name).join("-")}`), props);
}

function plainText(tokens: Token[] | undefined): string {
  if (!tokens) return "";
  const out: string[] = [];
  for (const t of tokens) out.push(tokenInlineText(t));
  return out.join("").replace(/\s+/g, " ").trim();
}

function tokenInlineText(tok: Tokens.Generic): string {
  if (tok.type === "text" || tok.type === "escape") return (tok as Tokens.Text | Tokens.Escape).text ?? "";
  if (tok.type === "codespan") return (tok as Tokens.Codespan).text ?? "";
  if (tok.type === "br") return " ";
  if (tok.type === "image") return (tok as Tokens.Image).text ?? "";
  if (tok.type === "link" || tok.type === "strong" || tok.type === "em" || tok.type === "del") {
    const sub = (tok as Tokens.Link | Tokens.Strong | Tokens.Em | Tokens.Del).tokens;
    return plainText(sub);
  }
  if (tok.type === "html") return ""; // strip raw inline HTML — same safety rationale as block HTML
  return "";
}

/** Final scrub: any inline HTML that marked's tokenizer left embedded in a text run is stripped
 *  here. SPEC §11.2 — imported content is data, never instruction. We don't want a stray `<img
 *  onerror=…>` reaching the outline or, later, the agent's prompt. */
function scrubInlineHtml(s: string): string {
  return s.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

// --- Notion toggles (`<details>` from notion-to-md) ------------------------

interface ExtractedToggle {
  title: string;
  body: string;
}

/** Pull `<details><summary>T</summary>B</details>` out of the markdown, replacing each with a
 *  sentinel so marked's tokenizer doesn't try to parse them as HTML and emit them as raw html
 *  tokens (which we then drop). The text we splice back in is a non-marked sentinel paragraph
 *  that we remove before adding the toggle. */
function extractNotionToggles(md: string): { toggles: ExtractedToggle[]; stripped: string } {
  const toggles: ExtractedToggle[] = [];
  // The regex is intentionally narrow — we only match a single-line `<summary>...</summary>` and
  // any inline body up to the closing `</details>`. Nested details are matched inside-out by the
  // global flag; we don't expect nesting in Notion exports.
  const re = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  const stripped = md.replace(re, (_match, summary: string, body: string) => {
    const title = decodeEntities(summary).trim();
    const cleaned = stripMd(body.trim());
    toggles.push({ title, body: cleaned });
    // A zero-width-ish placeholder keeps marked's line numbering stable. We strip it later by
    // matching an empty paragraph; marked skips empty paragraphs (we filter them in the parser).
    return "\n";
  });
  return { toggles, stripped };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripMd(s: string): string {
  // Strip the wrapper markdown that notion-to-md emits inside toggle bodies: leading/trailing
  // pipes, list markers, blockquote markers. This is best-effort — the body is data, not source.
  return s
    .split("\n")
    .map((line) => line.replace(/^\s*>\s?/, "").replace(/^\s*[-*]\s+/, ""))
    .join("\n")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// --- Zip → tree of pages --------------------------------------------------

const MD_EXT = /\.md$/i;
const TEXT_EXTS = /\.(md|markdown)$/i;

/**
 * Parse a Notion export zip. Each `.md` file becomes an `ImportedPage`; folder structure becomes
 * parent/child relationships. Non-md files (assets, csv) are ignored at the top level — the asset
 * pipeline is out of scope for this slice (SPEC §8.5 marks assets as best-effort).
 */
export function parseZip(bytes: Uint8Array): ImportedTree {
  const files = unzipSync(bytes);
  const pages: ImportedPage[] = [];
  for (const [path, data] of Object.entries(files)) {
    if (!TEXT_EXTS.test(path)) continue;
    if (path.includes("/__MACOSX/")) continue; // OS X metadata
    const text = new TextDecoder("utf-8").decode(data);
    const doc = parseMarkdown(text);
    const title = inferTitle(path, doc, text);
    pages.push({ path: normalizePath(path), title, doc, rootBlockIds: doc.map((b) => b.id) });
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));
  const tree = buildTree(pages);
  return { pages, tree };
}

/** A top-level markdown file gets a synthetic page. */
export function parseMarkdownAsPage(filename: string, md: string): ImportedPage {
  const doc = parseMarkdown(md);
  const title = inferTitle(filename, doc, md);
  return { path: filename, title, doc, rootBlockIds: doc.map((b) => b.id) };
}

function normalizePath(p: string): string {
  return p.replace(/^\.\//, "").replace(/\\/g, "/");
}

function inferTitle(path: string, doc: Doc, raw: string): string {
  // Prefer the first heading (h1, h2, or h3) — most Notion exports put the title at the top. Fall
  // back to the first non-empty non-heading line, then to the filename stem.
  for (const block of doc) {
    if (/^h[1-3]$/.test(block.type) && block.text) return block.text;
  }
  const firstLine = raw.split("\n").map((l) => l.trim()).find((l) => l.length > 0 && !l.startsWith("#"));
  if (firstLine) return firstLine.replace(/^#+\s*/, "").slice(0, 80);
  return path.split("/").pop()!.replace(MD_EXT, "");
}

function buildTree(pages: ImportedPage[]): ImportedTreeNode[] {
  // Two-pass: index by path, then link parents via directory match.
  const byPath = new Map<string, ImportedTreeNode>();
  for (const p of pages) byPath.set(p.path, { ...p, children: [] });
  const roots: ImportedTreeNode[] = [];
  for (const node of byPath.values()) {
    const dir = node.path.includes("/") ? node.path.slice(0, node.path.lastIndexOf("/")) : "";
    if (dir && byPath.has(`${dir}.md`)) {
      // A file's natural parent is the matching .md in the same directory (Notion folder → file).
      // We didn't index that .md as a page (it's a folder marker, not a content file), so the file
      // becomes a top-level page. This branch shouldn't fire in practice.
      roots.push(node);
    } else if (dir) {
      // Find a sibling whose path is the directory. Notion doesn't index folders, so this is rare;
      // when it happens, the file becomes a root with its directory as a visible name.
      const parent = byPath.get(`${dir}.md`) ?? byPath.get(`${dir}/index.md`);
      if (parent) {
        parent.children.push(node);
        continue;
      }
      // Nested under a folder: hoist to root, prefix title with the folder name for context.
      const folder = dir.split("/").pop()!;
      node.title = `${folder} / ${node.title}`;
      roots.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

// --- Preview outline ------------------------------------------------------

/** Build a compact outline (id → type → summary) for a single page. Mirrors the agent's view. */
export function pageOutline(page: ImportedPage): { id: string; type: string; summary: string; depth: number }[] {
  const out: { id: string; type: string; summary: string; depth: number }[] = [];
  const walk = (blocks: Doc, depth: number): void => {
    for (const b of blocks) {
      out.push({ id: b.id, type: b.type, summary: summarize(b), depth });
      if (b.children?.length) walk(b.children, depth + 1);
    }
  };
  walk(page.doc, 0);
  return out;
}

const SUMMARY_MAX = 80;

function summarize(block: Block): string {
  if (block.type === "table") {
    const props = block.props as TableProps | undefined;
    if (props) {
      return `table ${props.rows.length}×${props.columns.length} (${props.columns.map((c) => c.name).join(", ")})`;
    }
    return "table";
  }
  const text = (block.text ?? "").replace(/\s+/g, " ").trim();
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text;
}

// --- Re-exports for the route layer ---------------------------------------

export type { Doc, Block };
