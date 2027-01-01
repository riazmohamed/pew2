/**
 * A Pew call's Android half: the audio route and the locked-screen mic.
 *
 * iOS gets both from the system (`UIBackgroundModes: audio`, CallKit, and the
 * `pew-audio-route` module). Android has neither, so:
 *
 * - **Route.** InCallManager runs the call on the "Call sound" setting's output
 *   (the loudspeaker unless changed) and moves it to earphones when some are
 *   connected (Bluetooth on Android 12+ needs the runtime `BLUETOOTH_CONNECT`
 *   grant; refusing it only means no Bluetooth). The call screen's speaker
 *   button overrides that for the call. The rules are `callOutput.ts`'s.
 * - **Locked screen.** Android cuts the microphone of an app that is not in
 *   front unless a microphone foreground service runs, and only lets that
 *   start while the app is in front with the mic granted. So it starts when
 *   the call goes live (the transport has the mic by then), and stops with
 *   the call (`modules/voice-call-service`).
 *
 * Every function is a no-op off Android, and never throws: a call goes ahead
 * without whatever part failed.
 */
import { DeviceEventEmitter, PermissionsAndroid, Platform } from "react-native";
import InCallManager from "react-native-incall-manager";
import { startVoiceCallService, stopVoiceCallService } from "../../modules/voice-call-service";
import { forcedSpeaker, readCallRoute, type CallOutput, type CallRoute } from "../callOutput";
import { getCallOutput, subscribeCallOutput } from "./callOutputStore";

const android = Platform.OS === "android";

let routed = false;
let started: CallOutput | undefined;
let button: boolean | undefined;
let earphones = false;
let forced: boolean | undefined;
let unsubscribe: (() => void) | undefined;

/** Bring the live route in line with the setting, the button and the earphones. */
function applyRoute(): void {
  if (!started) return;
  const next = forcedSpeaker({ started, setting: getCallOutput(), button, earphones });
  if (next === forced) return;
  // Without a boolean InCallManager follows the connected devices again.
  InCallManager.setForceSpeakerphoneOn(next as boolean);
  forced = next;
}

/**
 * The call is starting: ask for Bluetooth once, then route it as a phone call.
 * `onRoute` hears where it really plays, first as it starts.
 */
export function beginAndroidCall(onRoute: (route: CallRoute) => void): void {
  if (!android || routed) return;
  routed = true;
  button = undefined;
  earphones = false;
  forced = undefined;
  const devices = DeviceEventEmitter.addListener("onAudioDeviceChanged", (event: unknown) => {
    const route = readCallRoute(event);
    if (!route) return;
    // Connecting earphones is a newer choice than the button.
    if (route.earphones && !earphones) button = undefined;
    earphones = route.earphones;
    applyRoute();
    onRoute(route);
  });
  const setting = subscribeCallOutput(() => {
    button = undefined;
    applyRoute();
  });
  unsubscribe = () => {
    devices.remove();
    setting();
  };
  void (async () => {
    if (Number(Platform.Version) >= 31) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT).catch(
        () => undefined,
      );
    }
    // Ended while the permission was being asked: nothing to route.
    if (!routed) return;
    try {
      // "video" is InCallManager's name for a call that defaults to the loudspeaker.
      const output = getCallOutput();
      InCallManager.start({ media: output === "speaker" ? "video" : "audio", auto: true });
      started = output;
      // No screen-off at the ear. `start` turns on the proximity sensor, and
      // the screen going off and on under Pew's animated canvas is where the
      // app crashed mid-call (Skia SIGSEGV, 20 Oct, twice). A phone in a car
      // mount wants the screen on anyway.
      InCallManager.stopProximitySensor();
    } catch {
      // No routing module: WebRTC's own default route plays the call.
    }
  })();
}

/** The call is live, so the mic is granted: keep it with the screen locked. */
export function androidCallLive(): void {
  if (!android) return;
  startVoiceCallService("Call with Pew", "Pew is on the line. Tap to return.");
}

/** The call is over: give the audio back and stop the service. Safe twice. */
export function endAndroidCall(): void {
  if (!android) return;
  stopVoiceCallService();
  if (!routed) return;
  routed = false;
  started = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
  try {
    InCallManager.stop();
  } catch {
    // Never started.
  }
}

/** Whether this build switches the speaker here (Android: always, via InCallManager). */
export const androidSpeakerSwitch = android;

/** The Speaker button: the loudspeaker, or back to earphones or the earpiece. True when it switched. */
export function setAndroidSpeaker(on: boolean): boolean {
  if (!android || !started) return false;
  button = on;
  try {
    applyRoute();
    return true;
  } catch {
    return false;
  }
}
