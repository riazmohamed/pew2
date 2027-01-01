import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { brand as everyday, type Brand } from "./brand";
import { brand as hq } from "./brand.hq";
import { pewInk } from "./pew/palette";
import { orbitPeriod, orbitPoint, ORBIT_FLAT, SATELLITES } from "./orbit";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

test("the everyday app keeps its own colours", () => {
  expect([everyday.color.bg, everyday.color.accent, everyday.scanner, everyday.wordmark]).toEqual([
    "#0a0a0c",
    "#b0b6ff",
    "#ff7a66",
    "pew2",
  ]);
  expect(everyday.pew.base).toEqual([224, 122, 90]);
});

test.each([
  ["everyday", everyday],
  ["HQ", hq],
] as [string, Brand][])("%s text reads on every surface", (_name, { color }) => {
  for (const surface of [color.bg, color.drawer, color.surfaceRaised, color.surfacePressed]) {
    for (const ink of [color.text, color.textDim, color.textFaint, color.accent, "#ff6b60"]) {
      expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(contrast(color.onAccent, color.accent)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(color.accent, color.accentSoft)).toBeGreaterThanOrEqual(4.5);
});

test("every agent's lit Pew still reads on HQ's canvas", () => {
  for (const color of ["#d97757", "#4285f4", "#10a37f", "#8b7cf6", "#2563eb", "#94a3b8"]) {
    expect(contrast(pewInk(color), hq.color.bg)).toBeGreaterThanOrEqual(4.5);
  }
});

test("HQ's opening screen is the colour its first page opens on", () => {
  const configure = createRequire(import.meta.url)("../app.config.js");
  const { expo } = createRequire(import.meta.url)("../app.json");
  const before = process.env.PEW2_APP;
  process.env.PEW2_APP = "hq";
  const app = configure({ config: structuredClone(expo) });
  if (before === undefined) delete process.env.PEW2_APP;
  else process.env.PEW2_APP = before;
  const splash = app.plugins.find(
    (p: unknown) => Array.isArray(p) && p[0] === "expo-splash-screen",
  );
  expect(splash[1].backgroundColor).toBe(hq.color.bg);
});

test("the computers keep apart on the ring and come back to where they began", () => {
  const all = Array.from({ length: SATELLITES }, (_, i) => orbitPoint(0.06, i));
  for (const [i, p] of all.entries()) {
    const next = all[(i + 1) % SATELLITES]!;
    expect(Math.hypot(p.x - next.x, (p.y - next.y) / ORBIT_FLAT)).toBeCloseTo(Math.sqrt(3), 5);
    expect(orbitPoint(1.06, i).x).toBeCloseTo(p.x, 9);
    expect(p.opacity).toBeGreaterThanOrEqual(0.5);
  }
});

test("the ring hurries for work and parks when the computer is away", () => {
  expect(orbitPeriod("sleepy")).toBe(0);
  expect(orbitPeriod("working")).toBeLessThan(orbitPeriod("idle"));
});
