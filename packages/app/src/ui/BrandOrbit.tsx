/**
 * What circles a large Pew. Nothing in the everyday app; pew2 HQ swaps in
 * `BrandOrbit.hq.tsx` at build time (see `brand.ts`).
 */
import type { ReactNode } from "react";
import type { PewMood } from "../pew/engine";

export interface BrandOrbitProps {
  /** Pew's size: the edge of the box the orbit shares with him. */
  size: number;
  mood: PewMood;
  children: ReactNode;
}

export function BrandOrbit({ children }: BrandOrbitProps) {
  return children;
}
