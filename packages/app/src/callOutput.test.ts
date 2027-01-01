import { expect, test } from "bun:test";
import { forcedSpeaker, parseCallOutput, readCallRoute } from "./callOutput";

const call = {
  started: "speaker",
  setting: "speaker",
  button: undefined,
  earphones: false,
} as const;

test("the loudspeaker is the default; only a stored earpiece changes it", () => {
  expect(parseCallOutput(null)).toBe("speaker");
  expect(parseCallOutput("junk")).toBe("speaker");
  expect(parseCallOutput("speaker")).toBe("speaker");
  expect(parseCallOutput("earpiece")).toBe("earpiece");
});

test("nothing is forced on a plain call, so earphones can take over", () => {
  expect(forcedSpeaker(call)).toBeUndefined();
  expect(forcedSpeaker({ ...call, earphones: true })).toBeUndefined();
  expect(forcedSpeaker({ ...call, started: "earpiece", setting: "earpiece" })).toBeUndefined();
});

test("Speaker off goes back to connected earphones, not the earpiece", () => {
  expect(forcedSpeaker({ ...call, earphones: true, button: true })).toBe(true);
  expect(forcedSpeaker({ ...call, earphones: true, button: false })).toBeUndefined();
  expect(forcedSpeaker({ ...call, button: false })).toBe(false);
});

test("changing the setting during a call applies at once, unless earphones are in", () => {
  expect(forcedSpeaker({ ...call, setting: "earpiece" })).toBe(false);
  expect(forcedSpeaker({ ...call, started: "earpiece" })).toBe(true);
  expect(forcedSpeaker({ ...call, setting: "earpiece", earphones: true })).toBeUndefined();
});

test("reads InCallManager's device event", () => {
  expect(
    readCallRoute({
      selectedAudioDevice: "BLUETOOTH",
      availableAudioDeviceList: '["SPEAKER_PHONE","BLUETOOTH","EARPIECE"]',
    }),
  ).toEqual({ speaker: false, earphones: true, output: "BLUETOOTH" });
  expect(
    readCallRoute({
      selectedAudioDevice: "SPEAKER_PHONE",
      availableAudioDeviceList: '["SPEAKER_PHONE","EARPIECE"]',
    }),
  ).toEqual({ speaker: true, earphones: false, output: "SPEAKER_PHONE" });
  expect(readCallRoute(null)).toBeUndefined();
  expect(readCallRoute({})).toBeUndefined();
});
