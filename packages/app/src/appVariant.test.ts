import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const { expo } = await Bun.file(join(root, "app.json")).json();
const configure = createRequire(import.meta.url)("../app.config.js") as {
  (input: { config: any }): any;
  firebaseCovers(file: string, packageName: string): boolean;
};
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
  expect([hq.name, hq.scheme]).toEqual(["pew2 HQ", "pew2hq"]);
  expect(hq.android.adaptiveIcon.monochromeImage).toBeUndefined();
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
  expect(splash[1].image).toBe("./assets/hq/splash-icon.png");
  for (const file of [hq.icon, hq.android.adaptiveIcon.foregroundImage, splash[1].image]) {
    expect(existsSync(join(root, file))).toBe(true);
  }
});

test("a mistyped app name stops the build instead of replacing the everyday app", () => {
  expect(() => build("hw")).toThrow("Unknown PEW2_APP");
});

test("HQ uses a Firebase file only when it lists HQ", () => {
  process.env.PEW2_APP = "hq";
  const file = join(mkdtempSync(join(tmpdir(), "pew2-variant-")), "google-services.json");
  const list = (name: string) =>
    writeFileSync(
      file,
      JSON.stringify({
        client: [{ client_info: { android_client_info: { package_name: name } } }],
      }),
    );
  list("io.github.kenkaiii.pew2");
  expect(configure.firebaseCovers(file, "io.github.kenkaiii.pew2.hq")).toBe(false);
  list("io.github.kenkaiii.pew2.hq");
  expect(configure.firebaseCovers(file, "io.github.kenkaiii.pew2.hq")).toBe(true);
});
