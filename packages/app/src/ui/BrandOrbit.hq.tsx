/**
 * pew2 HQ's signature: the computers it runs, circling Pew on a tilted ring.
 * They speed up while an agent works, park and dim while the computer is away,
 * and a ping spreads from Pew while there is work on.
 *
 * Plain views moved by Reanimated, never Skia: Skia's frame loops are what
 * crashed Android (see `motionMode.ts`), so this runs in Calm too and stops
 * only for the phone's own Reduce Motion or the app leaving the screen.
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { PEW_BODY_CY } from "../pew/engine";
import { ORBIT_FLAT, ORBIT_RX, SATELLITES, orbitPeriod, orbitPoint } from "../orbit";
import { theme } from "../theme";
import { useSystemReducedMotion } from "./accessibilityState";
import type { BrandOrbitProps } from "./BrandOrbit";
import { useAppActive } from "./useAppActive";

const TILT = "-16deg";
const PING_MS = 2600;
const INDEXES = Array.from({ length: SATELLITES }, (_, i) => i);

export function BrandOrbit({ size, mood, children }: BrandOrbitProps) {
  const moving = useAppActive();
  const reduced = useSystemReducedMotion();
  const period = orbitPeriod(mood);
  const run = moving && !reduced;
  // Starts off the axis, so a parked ring still shows all three.
  const turn = useSharedValue(0.06);

  useEffect(() => {
    if (!run || period === 0) return;
    // From wherever it is now, so a change of speed never jumps.
    const from = turn.value % 1;
    turn.value = from;
    turn.value = withRepeat(withTiming(from + 1, { duration: period, easing: Easing.linear }), -1);
    return () => cancelAnimation(turn);
  }, [run, period, turn]);

  const parked = period === 0;
  return (
    <View>
      <Half size={size} turn={turn} front={false} parked={parked} />
      {run && period === 5000 ? <Ping size={size} /> : null}
      {children}
      <Half size={size} turn={turn} front parked={parked} />
    </View>
  );
}

interface HalfProps {
  size: number;
  turn: SharedValue<number>;
  front: boolean;
  parked: boolean;
}

/** The half of the ring behind Pew, or the half in front, with what is on it. */
function Half({ size, turn, front, parked }: HalfProps) {
  const rx = size * ORBIT_RX;
  const ry = rx * ORBIT_FLAT;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.centre,
        { left: size / 2, top: size * PEW_BODY_CY, opacity: parked ? 0.4 : 1 },
      ]}
    >
      <View style={[styles.clip, { left: -rx, width: rx * 2, top: front ? 0 : -ry, height: ry }]}>
        <View
          style={[
            styles.ring,
            {
              width: rx * 2,
              height: rx * 2,
              borderRadius: rx,
              top: (front ? 0 : ry) - rx,
              opacity: front ? 0.9 : 0.45,
            },
          ]}
        />
      </View>
      {INDEXES.map((i) => (
        <Satellite
          key={i}
          index={i}
          rx={rx}
          dot={Math.max(6, size * 0.045)}
          turn={turn}
          front={front}
        />
      ))}
    </View>
  );
}

interface SatelliteProps {
  index: number;
  rx: number;
  dot: number;
  turn: SharedValue<number>;
  front: boolean;
}

function Satellite({ index, rx, dot, turn, front }: SatelliteProps) {
  const style = useAnimatedStyle(() => {
    const p = orbitPoint(turn.value, index);
    return {
      opacity: p.front === front ? p.opacity : 0,
      transform: [{ translateX: p.x * rx }, { translateY: p.y * rx }, { scale: p.scale }],
    };
  });
  const halo = dot * 2.2;
  return (
    <Animated.View
      style={[
        styles.halo,
        { width: halo, height: halo, borderRadius: halo / 2, left: -halo / 2, top: -halo / 2 },
        style,
      ]}
    >
      <View style={[styles.dot, { width: dot, height: dot, borderRadius: dot / 2 }]} />
    </Animated.View>
  );
}

/** One ring spreading out from Pew and fading, over and over. */
function Ping({ size }: { size: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: PING_MS, easing: Easing.out(Easing.quad) }), -1);
    return () => cancelAnimation(t);
  }, [t]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.55 * (1 - t.value),
    transform: [{ scale: 0.6 + t.value * 0.55 }],
  }));
  const r = size * ORBIT_RX;
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ping,
        {
          width: r * 2,
          height: r * 2,
          borderRadius: r,
          left: size / 2 - r,
          top: size * PEW_BODY_CY - r,
        },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  centre: { position: "absolute", width: 0, height: 0, transform: [{ rotate: TILT }] },
  clip: { position: "absolute", overflow: "hidden" },
  ring: {
    position: "absolute",
    left: 0,
    borderWidth: 1.5,
    borderColor: theme.color.accent,
    transform: [{ scaleY: ORBIT_FLAT }],
  },
  halo: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(111,208,255,0.22)",
  },
  dot: { backgroundColor: theme.color.accent },
  ping: { position: "absolute", borderWidth: 1.5, borderColor: theme.color.accent },
});
