// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The four default themes (SPEC §8.1, §9). A theme is a set of CSS custom properties applied at `:root`;
// this file is the canonical source the frontend fetches via `/onboarding/palettes` to render swatches
// and repaint the chrome live. Ids are pinned by features/onboarding.feature (graphite | paper | forest |
// sunset) and stored on `Workspace.paletteId`.
//
// Each palette is a deliberate point of view rather than a stock scheme — a considered three-step surface
// ramp (bg → surface → surface-2), a three-step ink ramp (text → muted → faint), one confident accent with
// its own contrast colour, plus a hairline and a focus ring. The token keys are shared across all four so
// the UI is written once against the variables and every theme just supplies different values.

export interface Palette {
  id: string;
  name: string;
  /** One-line character note — shown under the swatch during onboarding. */
  note: string;
  /** CSS custom properties applied at `:root` by the theme provider. */
  tokens: Record<string, string>;
}

export const PALETTES: Palette[] = [
  {
    id: "graphite",
    // Ink on warm slate. A calm, precise dark that leans faintly blue; the accent is a soft periwinkle,
    // never an acid neon — this is the default, so it stays quiet.
    name: "Graphite",
    note: "Ink on warm slate",
    tokens: {
      "--color-bg": "#14161a",
      "--color-surface": "#1b1e24",
      "--color-surface-2": "#232730",
      "--color-text": "#e7e9ee",
      "--color-muted": "#a3a9b5",
      "--color-faint": "#6b7280",
      "--color-accent": "#8aa0ff",
      "--color-accent-contrast": "#0d0f13",
      "--color-border": "#2b2f38",
      "--color-ring": "#8aa0ff",
    },
  },
  {
    id: "paper",
    // Warm writing paper with fountain-pen ink. Deliberately NOT the cream + terracotta default — the
    // accent is a deep aubergine, editorial and unexpected against the warm off-white.
    name: "Paper",
    note: "Ink on warm paper",
    tokens: {
      "--color-bg": "#f4f1e8",
      "--color-surface": "#fffdf7",
      "--color-surface-2": "#ece7d9",
      "--color-text": "#23201b",
      "--color-muted": "#6f6a5f",
      "--color-faint": "#9a9385",
      "--color-accent": "#6d3b5e",
      "--color-accent-contrast": "#fffdf7",
      "--color-border": "#e0dacb",
      "--color-ring": "#6d3b5e",
    },
  },
  {
    id: "forest",
    // Spruce and lichen. A deep, desaturated pine that reads misty rather than glossy; the accent is an
    // earthy sage, pulled well back from the stock material-green.
    name: "Forest",
    note: "Spruce and lichen",
    tokens: {
      "--color-bg": "#0e1613",
      "--color-surface": "#14201b",
      "--color-surface-2": "#1c2a23",
      "--color-text": "#dfe9e2",
      "--color-muted": "#93a89b",
      "--color-faint": "#5f7268",
      "--color-accent": "#86b17a",
      "--color-accent-contrast": "#0e1613",
      "--color-border": "#22322a",
      "--color-ring": "#86b17a",
    },
  },
  {
    id: "sunset",
    // Dusk over warm plum. A deep mauve-brown ground with a single ember accent — the warmth of late
    // light, tuned so the accent glows without tipping into a generic coral.
    name: "Sunset",
    note: "Dusk over warm plum",
    tokens: {
      "--color-bg": "#1a1215",
      "--color-surface": "#241a1e",
      "--color-surface-2": "#2f2126",
      "--color-text": "#f3e7e6",
      "--color-muted": "#c19a99",
      "--color-faint": "#8a6a6b",
      "--color-accent": "#f4915f",
      "--color-accent-contrast": "#1a1215",
      "--color-border": "#38262b",
      "--color-ring": "#f4915f",
    },
  },
];

const PALETTE_IDS = new Set(PALETTES.map((p) => p.id));

export function isValidPalette(id: string): boolean {
  return PALETTE_IDS.has(id);
}
