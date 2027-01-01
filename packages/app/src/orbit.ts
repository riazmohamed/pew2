/**
 * The maths of pew2 HQ's orbit, apart from its views so `bun test` can read
 * it: three computers on one tilted ring around Pew.
 */
import type { PewMood } from "./pew/engine";

/** The new Mac, the TMC Mac and Mint. */
export const SATELLITES = 3;
/** Ring radius as a share of Pew's box. His body is 0.29, so it clears him. */
export const ORBIT_RX = 0.44;
/** How far the ring is laid back: its height over its width. */
export const ORBIT_FLAT = 0.34;

export interface OrbitPoint {
  /** From the ring's centre, in ring radii. */
  x: number;
  y: number;
  scale: number;
  opacity: number;
  /** Passing in front of Pew rather than behind him. */
  front: boolean;
}

/** Where satellite `index` is once the ring has made `turn` turns. */
export function orbitPoint(turn: number, index: number): OrbitPoint {
  "worklet";
  const a = (turn + index / 3) * 2 * Math.PI;
  const near = Math.sin(a);
  return {
    x: Math.cos(a),
    y: near * 0.34,
    scale: 0.85 + near * 0.3,
    opacity: 0.75 + near * 0.25,
    front: near >= 0,
  };
}

/** One turn in ms: quick while an agent works, 0 (parked) while the computer is away. */
export function orbitPeriod(mood: PewMood): number {
  if (mood === "sleepy" || mood === "oops") return 0;
  if (mood === "working" || mood === "thinking" || mood === "celebrate") return 5000;
  return 14000;
}
