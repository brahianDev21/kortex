// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure, immutable, ID-anchored document operations (SPEC §7.2). No DB.
import { describe, it, expect } from "vitest";
import {
  buildOutline,
  findBlock,
  readBlock,
  insertBlock,
  updateBlock,
  deleteBlock,
  moveBlock,
} from "./document.js";
import type { Doc } from "./types.js";

// The populated fixture from agent-block-editing.feature (near-duplicate b_04/b_06, a table, a toggle).
const fixture = (): Doc => [
  { id: "b_01", type: "h1", text: "Expense categories" },
  { id: "b_02", type: "h2", text: "House" },
  {
    id: "b_03",
    type: "table",
    props: { rows: [{ cells: ["Rent", "1000", "1000"] }] },
    text: "Category, Planned, Actual",
  },
  { id: "b_04", type: "paragraph", text: "Rent is the largest monthly cost of the house" },
  {
    id: "b_05",
    type: "toggle",
    text: "Notes",
    children: [{ id: "b_05a", type: "paragraph", text: "collapsed note" }],
  },
  { id: "b_06", type: "paragraph", text: "Rent is the largest recurring cost of the house" },
];

describe("buildOutline", () => {
  it("returns ID + type + short summary for every block, including nested", () => {
    const outline = buildOutline(fixture());
    const ids = outline.map((o) => o.id);
    expect(ids).toContain("b_01");
    expect(ids).toContain("b_05a"); // nested child included
    const b02 = outline.find((o) => o.id === "b_02");
    expect(b02).toMatchObject({ type: "h2", depth: 0 });
    expect(typeof b02?.summary).toBe("string");
    const child = outline.find((o) => o.id === "b_05a");
    expect(child?.depth).toBe(1);
  });

  it("keeps summaries short (does not dump full block internals)", () => {
    const long = "x".repeat(500);
    const outline = buildOutline([{ id: "b", type: "paragraph", text: long }]);
    expect(outline[0]!.summary.length).toBeLessThan(long.length);
  });
});

describe("findBlock / readBlock", () => {
  it("finds a nested block by id", () => {
    expect(findBlock(fixture(), "b_05a")?.id).toBe("b_05a");
    expect(readBlock(fixture(), "b_05")?.children?.[0]?.id).toBe("b_05a");
  });
  it("returns null for a missing id", () => {
    expect(findBlock(fixture(), "b_99")).toBeNull();
    expect(readBlock(fixture(), "b_99")).toBeNull();
  });
});

describe("updateBlock (ID-anchored, immutable)", () => {
  it("updates only the targeted block among near-duplicates", () => {
    const before = fixture();
    const after = updateBlock(before, "b_06", { text: "UPDATED recurring cost" });
    expect(findBlock(after, "b_06")?.text).toBe("UPDATED recurring cost");
    expect(findBlock(after, "b_04")?.text).toBe(before[3]!.text); // untouched
    expect(before[5]!.text).toBe("Rent is the largest recurring cost of the house"); // input unmutated
  });
  it("throws for a missing id", () => {
    expect(() => updateBlock(fixture(), "b_99", { text: "x" })).toThrow(/b_99/);
  });
});

describe("insert / move address by id, not position", () => {
  it("inserts relative to the anchor id regardless of its index", () => {
    // shuffle so b_03 is not at its original index
    const shuffled: Doc = [...fixture()].reverse();
    const nb = { id: "b_new", type: "paragraph", text: "new" };
    const after = insertBlock(shuffled, { block: nb, anchorId: "b_03", position: "before" });
    const idx = after.findIndex((b) => b.id === "b_new");
    expect(after[idx + 1]!.id).toBe("b_03"); // placed immediately before b_03 wherever it is
  });
  it("moves a block next to an anchor by id", () => {
    const after = moveBlock(fixture(), "b_06", { anchorId: "b_01", position: "after" });
    const ids = after.map((b) => b.id);
    expect(ids.indexOf("b_06")).toBe(ids.indexOf("b_01") + 1);
    expect(after.filter((b) => b.id === "b_06")).toHaveLength(1); // moved, not duplicated
  });
});

describe("deleteBlock", () => {
  it("removes a nested block and throws on missing", () => {
    const after = deleteBlock(fixture(), "b_05");
    expect(findBlock(after, "b_05")).toBeNull();
    expect(() => deleteBlock(fixture(), "b_99")).toThrow(/b_99/);
  });
});
