// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reverse-diff helpers for page history (SPEC §6). A revision stores the JSON-Patch (RFC 6902) that steps
// the *newer* document back to the *older* one, so any prior version is reconstructed by walking reverse
// diffs backward from the live `Page.content`. rfc6902 works on plain JSON, so this generalizes to the
// real BlockNote/ProseMirror document JSON in the web slice.
import { createPatch, applyPatch, type Operation } from "rfc6902";
import type { Doc } from "./types.js";

export type { Operation };

/** The reverse patch: applying it to `next` yields `prev` (one step backward in history). */
export function reverseDiff(next: Doc, prev: Doc): Operation[] {
  return createPatch(next, prev);
}

/** Apply a reverse patch to a document, returning a new document (input is not mutated). */
export function applyReverse(doc: Doc, patch: Operation[]): Doc {
  const clone = structuredClone(doc);
  applyPatch(clone, patch);
  return clone;
}
