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

/** Doc-table shape (`server/src/doc/types.ts` TableProps) — narrowed here so the web layer doesn't import server types. */
interface DocTableProps {
  columns: { id: string; name: string }[];
  rows: { id: string; cells: Record<string, string> }[];
}

/** A row of the `gymRoutine` block. Mirrors `web/src/screens/GymRoutineBlock.tsx#GymRow`
 *  but kept local here so the lib adapter has no upward dependency on `screens/`. */
interface GymRow {
  id: string;
  name: string;
  sets: string;
  reps: string;
  rest: string;
  notes: string;
  day: string;
}

/** Defensive read of a `gymRoutine` block's rows. Drops anything that isn't shaped right. */
function readGymRows(props: Record<string, unknown> | undefined): GymRow[] {
  const r = props?.rows;
  if (!Array.isArray(r)) return [];
  const out: GymRow[] = [];
  for (const row of r) {
    if (!row || typeof row !== "object") continue;
    const o = row as Partial<GymRow>;
    if (typeof o.id !== "string" || typeof o.name !== "string") continue;
    out.push({
      id: o.id,
      name: o.name,
      sets: typeof o.sets === "string" ? o.sets : "",
      reps: typeof o.reps === "string" ? o.reps : "",
      rest: typeof o.rest === "string" ? o.rest : "",
      notes: typeof o.notes === "string" ? o.notes : "",
      day: typeof o.day === "string" ? o.day : "",
    });
  }
  return out;
}

/** Plaintext summary that the agent's outline sees — kept in lockstep with the same helper in
 *  `web/src/screens/GymRoutineBlock.tsx#gymSummary`. `blocks.test.ts` pins the format. */
function gymSummary(rows: GymRow[]): string {
  if (rows.length === 0) return "Gym routine · empty";
  const dayCounts = new Map<string, number>();
  for (const r of rows) dayCounts.set(r.day, (dayCounts.get(r.day) ?? 0) + 1);
  const days = [...dayCounts.entries()].map(([d, n]) => `${d} (${n})`).join(", ");
  return `Gym routine · ${rows.length} exercise${rows.length === 1 ? "" : "s"} · ${days}`;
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

function plainToInline(text: string | undefined, bold = false): BNInline[] {
  if (!text) return [];
  return [{ type: "text", text, styles: bold ? { bold: true } : {} }];
}

// --- BlockNote → Doc (save) ----------------------------------------------

/** Read a `pageLink`'s identity out of either shape: the Doc props the agent writes, or BlockNote props. */
function readPageLink(props: Record<string, unknown> | undefined, fallbackText?: string): {
  pageId: string;
  title: string;
} {
  const pageId = typeof props?.pageId === "string" ? props.pageId : "";
  const title =
    typeof props?.title === "string" && props.title ? props.title : fallbackText || "Untitled";
  return { pageId, title };
}

export function blockNoteToDoc(blocks: readonly BNBlock[]): Doc {
  return blocks.map((bn) => {
    // `pageLink` carries its identity in top-level `props` (that's the shape the server's
    // `create_subpage` writes). Stashing it under `bnProps` like every other block would bury
    // `pageId` one level down and break the next load, so it round-trips flat, with `text` mirroring
    // the title so the agent's outline shows the link by name.
    if (bn.type === "pageLink") {
      const { pageId, title } = readPageLink(bn.props);
      return { id: bn.id, type: "pageLink", text: title, props: { pageId, title } };
    }

    // `taskDatabase` also round-trips flat: its only state is `dbType` (the tasks themselves live in the
    // global /tasks store, not in the page content). `text` mirrors the type so the agent's outline shows
    // the block as "Task database (general)" rather than an empty row.
    if (bn.type === "taskDatabase") {
      const dbType = typeof bn.props?.dbType === "string" && bn.props.dbType ? bn.props.dbType : "general";
      return { id: bn.id, type: "taskDatabase", text: `Task database (${dbType})`, props: { dbType } };
    }

    // `gymRoutine` round-trips flat too: rows live inside the block (no separate Prisma table for this
    // personal-config block). `text` mirrors the row count + per-day breakdown so the agent's outline
    // shows what the block contains even though it can't read `props.rows` natively.
    if (bn.type === "gymRoutine") {
      const rows = readGymRows(bn.props);
      return { id: bn.id, type: "gymRoutine", text: gymSummary(rows), props: { rows } };
    }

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

    // Structured-table path: tables always rebuild from their canonical Doc props — the BlockNote stash
    // doesn't carry cell text reliably (it's a `TableContent` object, not an inline array), so even a
    // user-created table round-trips through the Doc shape. This keeps user and agent paths identical.
    if (block.type === "table") {
      return { id: block.id, type: "table", props: {}, content: buildTableContent(stash) };
    }

    // Mirror of the save path above: rebuild the link from flat props, falling back to `text` for a
    // title if an agent rewrote the block's text without touching props.
    if (block.type === "pageLink") {
      const { pageId, title } = readPageLink(stash, block.text);
      return { id: block.id, type: "pageLink", props: { pageId, title } };
    }

    // Mirror of the save path: rebuild the task database from its flat `dbType` prop.
    if (block.type === "taskDatabase") {
      const dbType = typeof stash.dbType === "string" && stash.dbType ? stash.dbType : "general";
      return { id: block.id, type: "taskDatabase", props: { dbType } };
    }

    // Mirror of the save path: rebuild the gym routine from its flat `rows` prop.
    if (block.type === "gymRoutine") {
      return { id: block.id, type: "gymRoutine", props: { rows: readGymRows(stash) } };
    }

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

function buildTableContent(props: Record<string, unknown>): {
  type: "tableContent";
  columnWidths: (number | undefined)[];
  rows: { cells: BNInline[][] }[];
} {
  const table = parseDocTable(props);
  // Equal-width columns is a safe default; BlockNote recomputes on render. Header row gets bold styling.
  const columnWidths: (number | undefined)[] = table.columns.map(() => undefined);
  const rows = table.rows.map((row, rowIdx) => {
    const cells = table.columns.map((col) => plainToInline(row.cells[col.id] ?? "", rowIdx === 0));
    return { cells };
  });
  return { type: "tableContent", columnWidths, rows };
}

function parseDocTable(props: Record<string, unknown>): DocTableProps {
  const empty: DocTableProps = { columns: [], rows: [] };
  const columns = props.columns;
  const rows = props.rows;
  if (!Array.isArray(columns) || !Array.isArray(rows)) return empty;
  const cols: { id: string; name: string }[] = [];
  for (const c of columns) {
    if (!c || typeof c !== "object") continue;
    const cc = c as { id?: unknown; name?: unknown };
    if (typeof cc.id === "string" && typeof cc.name === "string") cols.push({ id: cc.id, name: cc.name });
  }
  const rs: { id: string; cells: Record<string, string> }[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const rr = r as { id?: unknown; cells?: unknown };
    if (typeof rr.id !== "string" || !rr.cells || typeof rr.cells !== "object") continue;
    const cells: Record<string, string> = {};
    for (const [k, v] of Object.entries(rr.cells as Record<string, unknown>)) {
      cells[k] = typeof v === "string" ? v : String(v ?? "");
    }
    rs.push({ id: rr.id, cells });
  }
  return { columns: cols, rows: rs };
}

function fromDocType(docType: string): { type: string; props: Record<string, unknown> } {
  const heading = /^h([1-3])$/.exec(docType);
  if (heading) return { type: "heading", props: { level: Number(heading[1]) } };
  if (docType === "table") return { type: "table", props: {} };
  return { type: DOC_TO_BN[docType] ?? "paragraph", props: {} };
}
