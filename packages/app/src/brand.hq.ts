/**
 * pew2 HQ: the blue of its icon on a deep navy canvas, so a glance at any
 * screen says which app this is even when an agent's own colour leads.
 * Status colours stay the everyday app's: red means the same in both.
 */
import type { Brand } from "./brand";

export const brand: Brand = {
  color: {
    bg: "#061125",
    drawer: "#0d1d3a",
    surface: "#0d1d3a",
    surfaceRaised: "#14294b",
    surfacePressed: "#1b3057",
    border: "#264069",
    text: "#eef5ff",
    textDim: "#9ab0d0",
    textFaint: "#8fa6c8",
    glyph: "#c4d6ef",
    accent: "#6fd0ff",
    accentSoft: "#0e3555",
    onAccent: "#04141f",
  },
  composerBorder: "#35578a",
  stage: {
    dash: "#2d4a78",
    strip: "#0a1932",
    gridColor: "rgba(120,190,255,0.10)",
    fineColor: "rgba(120,190,255,0.10)",
  },
  glass: {
    control: "rgba(12,24,48,0.78)",
    raised: "rgba(19,36,67,0.86)",
    solidControl: "rgba(19,36,67,0.97)",
    solidRaised: "rgba(27,48,87,0.98)",
  },
  pew: {
    light: [182, 222, 255],
    base: [90, 165, 232],
    dark: [22, 62, 110],
    glow: [176, 218, 255],
    eye: [240, 248, 255],
    off: [22, 36, 56],
  },
  scanner: "#6fd0ff",
  wordmark: "pew2 HQ",
  install: {
    title: "Install on your HQ Mac",
    line: "Not on the Mac your pew2 app uses: pairing there again drops that app.",
  },
};
