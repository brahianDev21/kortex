// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The four default onboarding palettes (SPEC §8.1, §9). Themes are CSS custom-property token sets applied
// at `:root`; this is the canonical source of truth so the frontend can just fetch `/onboarding/palettes`
// and render the swatches + apply the tokens. Ids are pinned by features/onboarding.feature
// (graphite | paper | forest | sunset) and stored on `Workspace.paletteId`.

export interface Palette {
  id: string;
  name: string;
  /** CSS custom properties applied at `:root` by the theme provider. */
  tokens: Record<string, string>;
}

export const PALETTES: Palette[] = [
  {
    id: "graphite",
    name: "Graphite",
    tokens: {
      "--color-bg": "#1a1a1a",
      "--color-surface": "#242424",
      "--color-text": "#ededed",
      "--color-muted": "#9a9a9a",
      "--color-accent": "#7c9cff",
      "--color-border": "#333333",
    },
  },
  {
    id: "paper",
    name: "Paper",
    tokens: {
      "--color-bg": "#faf9f6",
      "--color-surface": "#ffffff",
      "--color-text": "#1f1d1a",
      "--color-muted": "#6b675f",
      "--color-accent": "#b5651d",
      "--color-border": "#e5e2da",
    },
  },
  {
    id: "forest",
    name: "Forest",
    tokens: {
      "--color-bg": "#0f1a14",
      "--color-surface": "#16241c",
      "--color-text": "#e6f0e9",
      "--color-muted": "#8fa898",
      "--color-accent": "#4caf78",
      "--color-border": "#25382c",
    },
  },
  {
    id: "sunset",
    name: "Sunset",
    tokens: {
      "--color-bg": "#1c1214",
      "--color-surface": "#2a1a1d",
      "--color-text": "#f6e9ea",
      "--color-muted": "#b58f95",
      "--color-accent": "#ff7a59",
      "--color-border": "#3d262a",
    },
  },
];

const PALETTE_IDS = new Set(PALETTES.map((p) => p.id));

export function isValidPalette(id: string): boolean {
  return PALETTE_IDS.has(id);
}
