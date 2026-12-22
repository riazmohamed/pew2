/**
 * A plain label: the system face for anything whose text is not ours to size.
 * A project name, a model, a time. The LED face (`Led`) costs about a third of
 * the width and cut those off; it stays for the brand and fixed headings.
 * Takes the same tones as `Led`, so one can stand in for the other.
 */
import { memo } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { theme } from "../../theme";
import { useAgentColor } from "./agentColor";
import type { LedTone } from "./Led";

export interface LabelProps {
  children: React.ReactNode;
  tone?: LedTone;
  /** Overrides the tone's colour (a provider's brand, a worker's role). */
  color?: string;
  size?: number;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  maxFontSizeMultiplier?: number;
}

const TONE: Record<Exclude<LedTone, "agent">, string> = {
  dim: theme.color.textDim,
  attention: theme.color.attention,
  plus: theme.color.success,
  minus: theme.color.danger,
  danger: theme.color.danger,
  text: theme.color.text,
};

function LabelView({
  children,
  tone = "dim",
  color,
  size = 12,
  style,
  numberOfLines = 1,
  maxFontSizeMultiplier,
}: LabelProps) {
  const agent = useAgentColor();
  const ink = color ?? (tone === "agent" ? agent : TONE[tone]);
  return (
    <Text
      numberOfLines={numberOfLines}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[
        {
          fontSize: size,
          lineHeight: Math.round(size * 1.35),
          fontWeight: "600",
          letterSpacing: 0.2,
          color: ink,
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export const Label = memo(LabelView);
