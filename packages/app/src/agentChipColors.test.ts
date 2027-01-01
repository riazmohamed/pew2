import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentChipColors } from "./agentChipColors";
import { contrastRatio } from "./ui/providerGradient";
import { brand } from "./brand";
import { brand as hq } from "./brand.hq";
// theme.ts takes its `orb` from the accent; it cannot load here (React Native).
const palette = { ...brand.color, orb: brand.color.accent };
const palettes = [palette, { ...hq.color, orb: hq.color.accent }];
test("actual normal, selected and disabled chip surfaces pair readable labels and markers", () => {
  for (const color of [undefined, "#000", "#fff", "#d97757", "#4285f4", "#00ff00", "invalid"]) {
    for (const palette of palettes)
      for (const selected of [false, true])
        for (const enabled of [false, true]) {
          const style = agentChipColors(color, selected, enabled, palette);
          expect(contrastRatio(style.text, style.background)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(style.marker, style.background)).toBeGreaterThanOrEqual(3);
        }
  }
});
test("selected is the accent pair, with no tick in the chip", () => {
  const on = agentChipColors("#d97757", true, true, palette);
  expect(on.background).toBe(palette.accentSoft);
  expect(on.text).toBe(palette.accent);
  const chip = readFileSync(join(import.meta.dir, "ui", "AgentChip.tsx"), "utf8");
  expect(chip).not.toContain("checkmark");
});
test("selection changes the neutral fill; disabled does not dim a whole control", () => {
  expect(agentChipColors("#d97757", false, true, palette).background).not.toBe(
    agentChipColors("#d97757", true, true, palette).background,
  );
  expect(agentChipColors("#d97757", false, false, palette).text).toBe(palette.textDim);
});
