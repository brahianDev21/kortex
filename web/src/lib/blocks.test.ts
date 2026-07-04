// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { blockNoteToDoc, docToBlockNote, inlineToPlain, type BNBlock, type Doc } from "./blocks";

const bnHeading: BNBlock = {
  id: "b1",
  type: "heading",
  props: { level: 2 },
  content: [{ type: "text", text: "Budget", styles: {} }],
};
const bnRich: BNBlock = {
  id: "b2",
  type: "paragraph",
  props: {},
  content: [
    { type: "text", text: "Rent is ", styles: {} },
    { type: "text", text: "large", styles: { bold: true } },
  ],
};

describe("blockNoteToDoc", () => {
  it("writes coarse type + plaintext text, and stashes the native block", () => {
    const doc = blockNoteToDoc([bnHeading, bnRich]);
    expect(doc[0]).toMatchObject({ id: "b1", type: "h2", text: "Budget" });
    expect(doc[1]).toMatchObject({ id: "b2", type: "paragraph", text: "Rent is large" });
    // native block is stashed for full-fidelity round-trip
    expect((doc[1]!.props as { bnType: string }).bnType).toBe("paragraph");
    expect((doc[0]!.props as { bnProps: { level: number } }).bnProps.level).toBe(2);
  });
});

describe("round-trip fidelity", () => {
  it("BlockNote → Doc → BlockNote preserves id, type, and styled inline content", () => {
    const back = docToBlockNote(blockNoteToDoc([bnHeading, bnRich]));
    expect(back[0]).toMatchObject({ id: "b1", type: "heading", props: { level: 2 } });
    expect(back[1]!.content).toEqual(bnRich.content); // bold styling survives
  });

  it("recurses into children", () => {
    const nested: BNBlock = {
      id: "p",
      type: "bulletListItem",
      content: [{ type: "text", text: "parent", styles: {} }],
      children: [{ id: "c", type: "paragraph", content: [{ type: "text", text: "child", styles: {} }] }],
    };
    const doc = blockNoteToDoc([nested]);
    expect(doc[0]!.type).toBe("bullet");
    expect(doc[0]!.children?.[0]).toMatchObject({ id: "c", text: "child" });
    const back = docToBlockNote(doc);
    expect(back[0]!.type).toBe("bulletListItem");
    expect(back[0]!.children?.[0]?.id).toBe("c");
  });
});

describe("agent edits win over a stale stash", () => {
  it("rebuilds from text (dropping stale styling) when text diverges from the stash", () => {
    // Simulate: user saved a bold paragraph, then the agent rewrote its text via update_block.
    const doc: Doc = blockNoteToDoc([bnRich]);
    doc[0]!.text = "Rent is now the largest cost"; // agent changed text, stash.inline is now stale
    const back = docToBlockNote(doc);
    expect(inlineToPlain(back[0]!.content)).toBe("Rent is now the largest cost");
    // it fell back to a single plain text run, not the stale two-run bold content
    expect((back[0]!.content as Array<{ text: string }>).length).toBe(1);
  });
});

describe("agent-authored block with no stash", () => {
  it("maps a coarse Doc block to a BlockNote block from text alone", () => {
    const doc: Doc = [{ id: "a", type: "h1", text: "Overview" }];
    const back = docToBlockNote(doc);
    expect(back[0]).toMatchObject({ id: "a", type: "heading", props: { level: 1 } });
    expect(inlineToPlain(back[0]!.content)).toBe("Overview");
  });

  it("maps an empty doc to an empty block array", () => {
    expect(docToBlockNote([])).toEqual([]);
  });
});
