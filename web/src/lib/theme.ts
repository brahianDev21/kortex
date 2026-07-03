// SPDX-License-Identifier: AGPL-3.0-or-later
// A theme is a bag of CSS custom properties (the canonical set lives on the backend in palettes.ts).
// Applying one writes the variables onto :root; because the whole UI is authored against these names,
// a single call repaints the entire chrome — the move onboarding shows off live.

export interface Palette {
  id: string;
  name: string;
  note: string;
  tokens: Record<string, string>;
}

export function applyPaletteTokens(tokens: Record<string, string>): void {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(key, value);
  }
}
