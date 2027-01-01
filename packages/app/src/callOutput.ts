/**
 * Where a Pew call plays on Android, as pure rules so `bun test` can read
 * them: the "Call sound" setting, the call screen's Speaker button, and
 * earphones. The store is `ui/callOutputStore.ts`; `ui/androidCall.ts` applies it.
 */
export type CallOutput = "speaker" | "earpiece";

export const CALL_OUTPUT_HINT = "Earphones take over when you connect them.";

/** A stored value; anything unreadable is the default, the loudspeaker. */
export function parseCallOutput(raw: string | null | undefined): CallOutput {
  return raw === "earpiece" ? "earpiece" : "speaker";
}

export interface CallRoute {
  speaker: boolean;
  /** Bluetooth or wired earphones are connected, whether or not the call plays there. */
  earphones: boolean;
  output: string;
}

/** InCallManager's `onAudioDeviceChanged`, whose device list is JSON in a string. */
export function readCallRoute(event: unknown): CallRoute | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const { selectedAudioDevice: output, availableAudioDeviceList: list } = event as {
    selectedAudioDevice?: unknown;
    availableAudioDeviceList?: unknown;
  };
  if (typeof output !== "string" || typeof list !== "string") return undefined;
  return {
    speaker: output === "SPEAKER_PHONE",
    earphones: /"(BLUETOOTH|WIRED_HEADSET)"/.test(list),
    output,
  };
}

/**
 * What to force: true the loudspeaker, false the earpiece, undefined nothing,
 * which leaves the call on connected earphones, else on the output it started with.
 */
export function forcedSpeaker(call: {
  started: CallOutput;
  setting: CallOutput;
  /** The Speaker button, once pressed. */
  button: boolean | undefined;
  earphones: boolean;
}): boolean | undefined {
  if (call.button === true) return true;
  if (call.earphones) return undefined;
  const wanted = call.button === false ? "earpiece" : call.setting;
  return wanted === call.started ? undefined : wanted === "speaker";
}
