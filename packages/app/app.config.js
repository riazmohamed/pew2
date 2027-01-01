/**
 * Keeps one person's Expo account out of everyone's repo.
 *
 * `eas init` writes `owner` and `extra.eas.projectId` straight into `app.json`,
 * which pins the project to whoever ran it. In a project whose whole pitch is
 * "fork it and rebuild", that is the wrong default twice over: a fork inherits
 * an account it cannot push to, and the first `eas build` in that fork either
 * fails or silently retargets someone else's project.
 *
 * So `app.json` stays account-neutral and the identity is supplied per machine:
 *
 * 1. `EAS_OWNER` / `EAS_PROJECT_ID` in the environment — for CI.
 * 2. `eas-project.json` beside this file — for a laptop. Gitignored.
 *
 * With neither, the config is exactly what is committed, which is what a fresh
 * clone should see. `npx eas init` then fills it in for that person.
 */
const fs = require("node:fs");
const path = require("node:path");

/**
 * The config without its comment keys. `app.json` documents its decisions in
 * `"//…"` keys beside the values they explain, which JSON cannot do any other
 * way; Expo's schema rejects them (`expo doctor`: additional property not
 * allowed). Dropped here, on the way out, so the notes stay where they are
 * read and nothing downstream (prebuild, Info.plist, plugins) ever sees one.
 */
function withoutNotes(value) {
  if (Array.isArray(value)) return value.map(withoutNotes);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith("//"))
      .map(([key, inner]) => [key, withoutNotes(inner)]),
  );
}

/** Whose account this working copy builds under. Absent on a fresh clone. */
function localIdentity() {
  const file = path.join(__dirname, "eas-project.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    // Never fail a build over this: an unreadable file means "not configured",
    // and the message has to say which file, or it reads as an Expo bug.
    console.warn(`Ignoring ${file}: ${error.message}`);
    return {};
  }
}

/**
 * A second app beside the first on one Android phone, paired with another
 * computer. Android keeps apps apart by package, so its own package is what
 * gives it its own pairing and chats; the name, icon and link scheme are how a
 * person and the OS tell them apart. Set `PEW2_APP=hq` and always start with
 * `npx expo prebuild --platform android --clean`: a prebuild over the other
 * app's `android/` keeps its link scheme too, and each would open the other.
 */
const VARIANTS = {
  hq: {
    name: "pew2 HQ",
    scheme: "pew2hq",
    suffix: ".hq",
    assets: "./assets/hq",
    canvas: "#061125",
  },
};

function withVariant(expo) {
  const id = process.env.PEW2_APP;
  if (!id) return expo;
  const variant = Object.hasOwn(VARIANTS, id) ? VARIANTS[id] : undefined;
  // A typo must not quietly build the everyday app over the one on the phone.
  if (!variant) throw new Error(`Unknown PEW2_APP "${id}". Known: ${Object.keys(VARIANTS)}`);
  const { name, scheme, suffix, assets, canvas } = variant;
  return {
    ...expo,
    name,
    scheme,
    icon: `${assets}/icon.png`,
    // Android only for now. The id still differs here so that an iOS build
    // could never install over the everyday app.
    ios: { ...expo.ios, bundleIdentifier: `${expo.ios.bundleIdentifier}${suffix}` },
    android: {
      ...expo.android,
      package: `${expo.android.package}${suffix}`,
      adaptiveIcon: {
        ...expo.android.adaptiveIcon,
        backgroundColor: canvas,
        foregroundImage: `${assets}/android-icon-foreground.png`,
        // A themed icon is one flat shape, identical in both apps.
        monochromeImage: undefined,
      },
    },
    plugins: expo.plugins.map((plugin) =>
      Array.isArray(plugin) && plugin[0] === "expo-splash-screen"
        ? [plugin[0], { ...plugin[1], image: `${assets}/splash-icon.png`, backgroundColor: canvas }]
        : plugin,
    ),
  };
}

/** Whether a Firebase file knows this package. The Android build fails on one that does not. */
function firebaseCovers(file, packageName) {
  if (!fs.existsSync(file)) return false;
  // The everyday build keeps taking the file as it is, so a bad one still fails loudly.
  if (!process.env.PEW2_APP) return true;
  const { client = [] } = JSON.parse(fs.readFileSync(file, "utf8"));
  const covered = client.some(
    (app) => app.client_info?.android_client_info?.package_name === packageName,
  );
  if (!covered) console.warn(`No Firebase app for ${packageName}: alerts need the app open.`);
  return covered;
}

/** Built on what Expo read from `app.json` (`config`), so the two never disagree. */
module.exports = ({ config }) => {
  const expo = withVariant(withoutNotes(config));
  // Expo marks the config it passed in with a hidden symbol, and checks it
  // came back (that this file builds on `app.json`, not beside it). The
  // marker is a symbol, so `withoutNotes` never copied it: carry it over.
  for (const key of Object.getOwnPropertySymbols(config)) expo[key] = config[key];
  const local = localIdentity();
  const owner = process.env.EAS_OWNER ?? local.owner;
  const projectId = process.env.EAS_PROJECT_ID ?? local.projectId;

  // Android push (the ring with the app closed) needs Firebase. The file is
  // one person's Firebase project, so it is gitignored like eas-project.json
  // and only used where it exists; without it the build is what it was.
  const googleServices = path.join(__dirname, "google-services.json");
  const android = firebaseCovers(googleServices, expo.android.package)
    ? { android: { ...expo.android, googleServicesFile: "./google-services.json" } }
    : {};

  return {
    ...expo,
    ...android,
    ...(owner ? { owner } : {}),
    ...(projectId ? { extra: { ...expo.extra, eas: { ...expo.extra?.eas, projectId } } } : {}),
  };
};

module.exports.firebaseCovers = firebaseCovers;
