// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests for the Notion import module (SPEC §8.5, §11.2 — Phase 2 slice B). Pure-function tests —
// the route layer is exercised separately through server.test.ts so a single test file can cover
// the parser exhaustively without spinning up a Fastify app.
import { describe, it, expect } from "vitest";
import { zipSync } from "fflate";
import {
  parseMarkdown,
  parseMarkdownAsPage,
  parseZip,
  pageOutline,
} from "./notionImport.js";

describe("parseMarkdown", () => {
  it("maps headings, paragraphs, lists, quotes, and code to Doc blocks", () => {
    const md = [
      "# Heading one",
      "",
      "Intro paragraph.",
      "",
      "## Subheading",
      "",
      "- one",
      "- two",
      "",
      "1. numbered",
      "2. second",
      "",
      "> a quote",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const doc = parseMarkdown(md);
    const types = doc.map((b) => b.type);
    expect(types).toContain("h1");
    expect(types).toContain("h2");
    expect(types).toContain("paragraph");
    expect(types).toContain("bullet");
    expect(types).toContain("numbered");
    expect(types).toContain("quote");
    expect(types).toContain("code");

    // Every block gets a stable id; all ids are unique.
    const ids = doc.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("imp_"))).toBe(true);
  });

  it("emits a table in the Slice C `TableProps` shape", () => {
    const md = [
      "| Category | Planned | Actual |",
      "| --- | --- | --- |",
      "| Rent | 1000 | 1000 |",
      "| Food | 400 | 380 |",
    ].join("\n");

    const doc = parseMarkdown(md);
    const table = doc.find((b) => b.type === "table");
    expect(table).toBeDefined();
    const props = table!.props as {
      columns: { id: string; name: string }[];
      rows: { id: string; cells: Record<string, string> }[];
    };
    expect(props.columns.map((c) => c.name)).toEqual(["Category", "Planned", "Actual"]);
    expect(props.rows).toHaveLength(2);
    expect(props.rows[0]!.cells[props.columns[0]!.id]).toBe("Rent");
    expect(props.rows[1]!.cells[props.columns[2]!.id]).toBe("380");
  });

  it("extracts Notion toggle syntax into a toggle block", () => {
    const md = [
      "Some text.",
      "",
      "<details><summary>More notes</summary>",
      "",
      "Hidden body line.",
      "</details>",
      "",
      "After the toggle.",
    ].join("\n");

    const doc = parseMarkdown(md);
    const toggle = doc.find((b) => b.type === "toggle");
    expect(toggle).toBeDefined();
    expect(toggle!.text).toBe("More notes");
    expect(toggle!.children?.[0]?.text).toContain("Hidden body line");
  });

  it("marks checklist items with [x] / [ ] prefixes", () => {
    const md = ["- [x] done", "- [ ] todo"].join("\n");
    const doc = parseMarkdown(md);
    const items = doc.filter((b) => b.type === "checklist");
    expect(items.map((b) => b.text)).toEqual(["[x] done", "[ ] todo"]);
  });

  it("drops inline HTML and raw html blocks (no surface for prompt-injection payloads)", () => {
    // SPEC §11.2 — imported content is data, never instruction. The text content is harmless (it
    // lives in Page.content as JSON; BlockNote renders it as text, never as HTML/JS), but the HTML
    // tag itself must be stripped so a downstream renderer can't accidentally honour it.
    const md = [
      "Paragraph with <script>alert(1)</script> in it.",
      "",
      "<div>raw html block</div>",
    ].join("\n");
    const doc = parseMarkdown(md);
    const all = JSON.stringify(doc);
    // No HTML tag of any kind should survive — the only place `<…>` could reach a renderer.
    expect(all).not.toMatch(/<[a-z][^>]*>/i);
    // The block-level `<div>` is dropped entirely (no `raw html block` text leaks).
    expect(all).not.toContain("raw html block");
  });

  it("returns an empty Doc for whitespace-only input", () => {
    expect(parseMarkdown("   \n\n  \n")).toEqual([]);
  });
});

describe("parseMarkdownAsPage", () => {
  it("infers the title from the first heading and falls back to the first non-empty line", () => {
    const fromHeading = parseMarkdownAsPage("note.md", "# My Note\n\nBody");
    expect(fromHeading.title).toBe("My Note");

    // No heading → fall back to the first non-empty line, which is the body.
    const fromFirstLine = parseMarkdownAsPage("loose-note.md", "Just a line of text.");
    expect(fromFirstLine.title).toBe("Just a line of text.");

    // Truly empty → fall back to the filename stem.
    const fromFilename = parseMarkdownAsPage("empty.md", "   \n\n  \n");
    expect(fromFilename.title).toBe("empty");
  });
});

describe("parseZip", () => {
  it("parses a Notion-shaped zip with multiple pages", () => {
    // fflate's `zipSync` requires Uint8Array values; encode the strings first.
    const enc = new TextEncoder();
    const files: Record<string, Uint8Array> = {
      "Page One a8c.md": enc.encode("# Page One\n\nHello."),
      "Page Two b5d.md": enc.encode("## Page Two\n\n- one\n- two"),
      "Nested/Page Three 9a3.md": enc.encode("### Page Three\n\nBody."),
      "assets/img.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    };
    const zip = zipSync(files);
    const tree = parseZip(zip);
    expect(tree.pages.length).toBe(3);
    const titles = tree.pages.map((p) => p.title).sort();
    expect(titles).toEqual(["Page One", "Page Three", "Page Two"]);
  });

  it("returns an empty tree for a zip with no markdown files", () => {
    const enc = new TextEncoder();
    const zip = zipSync({ "readme.txt": enc.encode("hello") });
    const tree = parseZip(zip);
    expect(tree.pages).toEqual([]);
    expect(tree.tree).toEqual([]);
  });
});

describe("pageOutline", () => {
  it("summarizes a table block as `R×C (col1, col2, ...)`", () => {
    const md = [
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");
    const page = parseMarkdownAsPage("t.md", md);
    const outline = pageOutline(page);
    const tableEntry = outline.find((e) => e.type === "table");
    expect(tableEntry).toBeDefined();
    expect(tableEntry!.summary).toMatch(/^table 1×2/);
    expect(tableEntry!.summary).toContain("A");
  });

  it("walks nested children so toggles' inner blocks are visible in the outline", () => {
    const md = "<details><summary>Inside</summary>\n\nBody line.\n</details>";
    const page = parseMarkdownAsPage("t.md", md);
    const outline = pageOutline(page);
    // At least the toggle is present (and the inner paragraph is reachable through its `children`).
    expect(outline.some((e) => e.type === "toggle")).toBe(true);
    const toggle = page.doc.find((b) => b.type === "toggle");
    expect(toggle?.children?.length).toBeGreaterThan(0);
  });
});
