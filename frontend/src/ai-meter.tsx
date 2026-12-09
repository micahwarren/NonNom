// Shared free-AI-logs meter for Scan + Describe: pips for the daily pool, remaining count, Premium shortcut.
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ThemeColors, fontSize, radius, spacing, useThemeStyles } from "./theme";
import { Button, Icon } from "./ui";

export function AiLogsMeter({ used, limit, sharedWith, testID }: { used: number; limit: number; sharedWith: string; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const router = useRouter();
  const left = Math.max(0, limit - used);
  return (
    <View style={s.wrap} testID={testID}>
      <View style={s.icon}><Icon name="sparkles" size={14} color={colors.brandPrimary} /></View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={s.text}>AI Logs · {left} of {limit} left today</Text>
        <View style={s.pips}>
          {Array.from({ length: limit }).map((_, i) => <View key={i} style={[s.pip, i < left && s.pipOn]} />)}
          <Text style={s.shared}>shared with {sharedWith}</Text>
        </View>
      </View>
      <Button title="Go Premium" size="sm" variant="ghost" onPress={() => router.push("/paywall")} />
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceTertiary, paddingLeft: spacing.md, paddingRight: spacing.xs, paddingVertical: spacing.xs, borderRadius: radius.lg },
  icon: { width: 28, height: 28, borderRadius: 9, backgroundColor: colors.surfaceSecondary, alignItems: "center", justifyContent: "center" },
  text: { fontWeight: "800", color: colors.onSurface, fontSize: fontSize.sm },
  pips: { flexDirection: "row", alignItems: "center", gap: 4 },
  pip: { width: 18, height: 5, borderRadius: 3, backgroundColor: colors.surfaceSecondary },
  pipOn: { backgroundColor: colors.brandPrimary },
  shared: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600", marginLeft: 4 },
});
