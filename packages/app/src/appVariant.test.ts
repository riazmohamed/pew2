import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const { expo } = await Bun.file(join(root, "app.json")).json();
const configure = createRequire(import.meta.url)("../app.config.js") as (input: {
  config: any;
}) => any;
const build = (variant?: string) => {
  if (variant === undefined) delete process.env.PEW2_APP;
  else process.env.PEW2_APP = variant;
  return configure({ config: structuredClone(expo) });
};
const before = process.env.PEW2_APP;

afterEach(() => {
  if (before === undefined) delete process.env.PEW2_APP;
  else process.env.PEW2_APP = before;
});

test("the everyday app keeps its identity", () => {
  const app = build();
  expect([app.name, app.scheme, app.icon]).toEqual(["pew2", "pew2", "./assets/icon.png"]);
  expect(app.android.package).toBe("io.github.kenkaiii.pew2");
  expect(app.ios.bundleIdentifier).toBe("io.github.kenkaiii.pew2");
});

test("pew2 HQ shares nothing the phone tells apps apart by", () => {
  const app = build();
  const hq = build("hq");
  expect(hq.name).toBe("pew2 HQ");
  for (const pick of [
    (c: any) => c.name,
    (c: any) => c.scheme,
    (c: any) => c.icon,
    (c: any) => c.android.package,
    (c: any) => c.android.adaptiveIcon.foregroundImage,
    (c: any) => c.ios.bundleIdentifier,
  ]) {
    expect(pick(hq)).not.toBe(pick(app));
  }
  const splash = hq.plugins.find((p: any) => Array.isArray(p) && p[0] === "expo-splash-screen");
  for (const file of [hq.icon, hq.android.adaptiveIcon.foregroundImage, splash[1].image]) {
    expect(existsSync(join(root, file))).toBe(true);
  }
});

test("a mistyped app name stops the build instead of replacing the everyday app", () => {
  expect(() => build("hw")).toThrow("Unknown PEW2_APP");
});
