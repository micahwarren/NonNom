// Home calorie ring: eaten vs. (adjusted) goal as a soft arc, remaining kcal in the centre. Presentational only.
import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import Animated, { Easing, useAnimatedProps, useSharedValue, withTiming } from "react-native-reanimated";
import { fontSize, useTheme } from "./theme";
import { fmtNum } from "./units";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export function CalorieRing({ eaten, goal, remaining, size = 148, testID }: { eaten: number; goal: number; remaining: number; size?: number; testID?: string }) {
  const { colors } = useTheme();
  const stroke = 13;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, eaten / Math.max(goal, 1)));
  const over = remaining < 0;
  const p = useSharedValue(0);
  useEffect(() => { p.value = withTiming(pct, { duration: 900, easing: Easing.out(Easing.cubic) }); }, [pct, p]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: c * (1 - p.value) }));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} testID={testID}
      accessibilityRole="progressbar" accessibilityValue={{ now: Math.round(pct * 100), min: 0, max: 100 }} accessibilityLabel={`${fmtNum(eaten)} of ${fmtNum(goal)} calories eaten`}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.surfaceTertiary} strokeWidth={stroke} fill="none" />
        <AnimatedCircle
          cx={size / 2} cy={size / 2} r={r} stroke={over ? colors.carbs : colors.brandPrimary} strokeWidth={stroke} fill="none"
          strokeLinecap="round" strokeDasharray={`${c} ${c}`} animatedProps={props} transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <Text style={[s.big, { color: colors.onSurface }]} testID="stat-remaining">{fmtNum(Math.max(0, remaining))}</Text>
      <Text style={[s.sub, { color: colors.textSecondary }]}>kcal left</Text>
    </View>
  );
}

const s = StyleSheet.create({
  big: { fontSize: fontSize.xxl, fontWeight: "800", letterSpacing: -1, fontVariant: ["tabular-nums"], lineHeight: 32 },
  sub: { fontSize: fontSize.xs, fontWeight: "700", marginTop: 2 },
});
