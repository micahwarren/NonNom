import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { Achievement, api } from "@/src/api";
import { Card, ErrorState, Icon, IconName, LoadingState, ScreenHeader } from "@/src/ui";

export default function Achievements() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const [data, setData] = useState<{ achievements: Achievement[]; unlocked_count: number; total: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { setErr(null); api.achievements().then(setData).catch(e => setErr(e.message)); };
  useEffect(() => { load(); }, []);
  const groups = data ? Array.from(new Set(data.achievements.map(a => a.group))) : [];
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Achievements" onBack={() => router.back()} subtitle={data ? `${data.unlocked_count} of ${data.total} unlocked` : undefined} />
      {err ? <ErrorState message={err} onRetry={load} /> : !data ? <LoadingState rows={4} /> : (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxxl }}>
          <Text style={styles.intro}>Earned from what you actually log — streaks, meals, protein, balance, water, movement, weigh-ins and check-ins. Most arrive in your first month or two; the two Legendary rewards take 100 days.</Text>
          {groups.map(g => (
            <View key={g} style={{ gap: spacing.sm }}>
              <Text style={styles.group}>{g}</Text>
              {data.achievements.filter(a => a.group === g).map(a => (
                <Card key={a.id} style={styles.row} testID={`achievement-${a.id}`}>
                  <View style={[styles.icon, a.unlocked && { backgroundColor: colors.brandSecondary }, !a.unlocked && { opacity: 0.7 }]}><Icon name={(a.icon + (a.unlocked ? "" : "-outline")) as IconName} size={22} color={a.unlocked ? colors.onBrandSecondary : colors.muted} /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.name, !a.unlocked && styles.nameLocked]}>{a.name}</Text>
                    <Text style={styles.desc}>{a.description}</Text>
                    {!a.unlocked && <View style={styles.barRow}><View style={styles.bar}><View style={[styles.fill, { width: `${Math.round(a.progress.pct * 100)}%` }]} /></View><Text style={styles.progressText}>{a.progress.value.toLocaleString()}/{a.progress.threshold.toLocaleString()}</Text></View>}
                    {!!a.reward_name && <Text style={styles.reward}>Reward: {a.reward_name}</Text>}
                  </View>
                  {a.unlocked && <Icon name="checkmark-circle" size={22} color={colors.success} />}
                </Card>
              ))}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md },
  icon: { width: 46, height: 46, borderRadius: radius.md, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  name: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  nameLocked: { color: colors.textSecondary },
  desc: { fontSize: fontSize.sm, color: colors.textSecondary, marginTop: 2 },
  reward: { fontSize: fontSize.xs, color: colors.onSurface, fontWeight: "700", marginTop: 4 },
  intro: { fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.xs },
  group: { fontSize: fontSize.sm, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.4, marginTop: spacing.sm },
  barRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: 6 },
  bar: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceTertiary, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.brandPrimary },
  progressText: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "700", minWidth: 56, textAlign: "right" },
});
