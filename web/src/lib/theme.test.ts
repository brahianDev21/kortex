// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { applyPaletteTokens } from "./theme";

describe("applyPaletteTokens", () => {
  it("writes every token as a CSS custom property on :root", () => {
    applyPaletteTokens({ "--color-bg": "#0e1613", "--color-accent": "#86b17a" });
    const root = document.documentElement.style;
    expect(root.getPropertyValue("--color-bg")).toBe("#0e1613");
    expect(root.getPropertyValue("--color-accent")).toBe("#86b17a");
  });

  it("repaints when a second palette is applied over the first", () => {
    applyPaletteTokens({ "--color-bg": "#14161a" });
    applyPaletteTokens({ "--color-bg": "#f4f1e8" });
    expect(document.documentElement.style.getPropertyValue("--color-bg")).toBe("#f4f1e8");
  });
});
