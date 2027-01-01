import { brand } from "./brand";

export const fallbackGlassTokens = {
  control: {
    fill: brand.glass.control,
    rim: "rgba(255,255,255,0.36)",
  },
  raised: {
    fill: brand.glass.raised,
    rim: "rgba(255,255,255,0.42)",
  },
  fillActive: "rgba(255,255,255,0.16)",
  fillPressed: "rgba(255,255,255,0.15)",
  intensity: 55,
} as const;

export const approvalActionColors = {
  allowFill: brand.color.accent,
  allowText: brand.color.onAccent,
  rejectFill: brand.color.surfaceRaised,
  rejectRim: brand.color.textDim,
  rejectText: brand.color.text,
} as const;
