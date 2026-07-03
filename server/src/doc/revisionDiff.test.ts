// SPDX-License-Identifier: AGPL-3.0-or-later
// Unit test — reverse-diff helpers (SPEC §6). Pure, no DB.
import { describe, it, expect } from "vitest";
import { reverseDiff, applyReverse } from "./revisionDiff.js";
import type { Doc } from "./types.js";

const prev: Doc = [
  { id: "b_01", type: "h1", text: "Budget" },
  { id: "b_02", type: "paragraph", text: "Rent is the largest cost" },
];
const next: Doc = [
  { id: "b_01", type: "h1", text: "Budget 2026" },
  { id: "b_02", type: "paragraph", text: "Rent is the largest cost" },
  { id: "b_03", type: "paragraph", text: "Groceries are second" },
];

describe("revisionDiff", () => {
  it("reverse diff applied to the newer doc reproduces the older doc exactly", () => {
    const patch = reverseDiff(next, prev);
    expect(applyReverse(next, patch)).toEqual(prev);
  });

  it("stores a JSON-Patch op array, not a full snapshot", () => {
    const patch = reverseDiff(next, prev);
    expect(Array.isArray(patch)).toBe(true);
    expect(patch.length).toBeGreaterThan(0);
    for (const op of patch) expect(op).toHaveProperty("op");
  });

  it("does not mutate its input document", () => {
    const patch = reverseDiff(next, prev);
    const snapshot = structuredClone(next);
    applyReverse(next, patch);
    expect(next).toEqual(snapshot);
  });
});
