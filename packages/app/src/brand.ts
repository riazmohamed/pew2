/**
 * What the two apps on one phone do not share: the everyday look here, pew2
 * HQ's in `brand.hq.ts`. Metro picks the file (`metro.config.js`) when
 * `PEW2_APP=hq`, so neither app ships the other's.
 */
import type { PewPalette } from "./pew/engine";

export interface Brand {
  color: {
    bg: string;
    drawer: string;
    surface: string;
    surfaceRaised: string;
    surfacePressed: string;
    border: string;
    text: string;
    textDim: string;
    textFaint: string;
    glyph: string;
    accent: string;
    accentSoft: string;
    onAccent: string;
  };
  composerBorder: string;
  stage: { dash: string; strip: string; gridColor: string; fineColor: string };
  glass: { control: string; raised: string; solidControl: string; solidRaised: string };
  /** Pew with no agent picked. */
  pew: PewPalette;
  /** The QR viewfinder's brackets. */
  scanner: string;
  wordmark: string;
  /** The setup page, where the wrong computer would lose the other app its pairing. */
  install: { title: string; line: string };
}

export const brand: Brand = {
  color: {
    bg: "#0a0a0c",
    drawer: "#141519",
    surface: "#141519",
    surfaceRaised: "#1c1e23",
    surfacePressed: "#24262c",
    border: "#2a2c33",
    text: "#f2f3f7",
    textDim: "#9a9ba5",
    textFaint: "#90919c",
    glyph: "#c8c9d2",
    accent: "#b0b6ff",
    accentSoft: "#262a4d",
    onAccent: "#0c0e26",
  },
  composerBorder: "#3a3c44",
  stage: {
    dash: "#34363e",
    strip: "#121317",
    gridColor: "rgba(255,255,255,0.055)",
    fineColor: "rgba(255,255,255,0.06)",
  },
  glass: {
    control: "rgba(20,21,25,0.72)",
    raised: "rgba(28,30,35,0.82)",
    solidControl: "rgba(35,35,39,0.96)",
    solidRaised: "rgba(47,47,52,0.98)",
  },
  pew: {
    light: [255, 202, 182],
    base: [224, 122, 90],
    dark: [107, 42, 26],
    glow: [255, 211, 193],
    eye: [255, 246, 241],
    off: [48, 35, 31],
  },
  scanner: "#ff7a66",
  wordmark: "pew2",
  install: { title: "Install on your computer", line: "Run these in a terminal, in order." },
};
