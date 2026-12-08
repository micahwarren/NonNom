import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, spacing } from "@/src/theme";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { Button, Card, Field, ScreenHeader, Segmented, useToast } from "@/src/ui";
import { fmtWeight, weightToKg, weightValue } from "@/src/units";
import { track } from "@/src/analytics";

export default function WeightScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date } = useLocalSearchParams<{ date?: string }>(); // set when adding to another day
  const toast = useToast();
  const { user, refresh } = useAuth();
  const [units, setUnits] = useState<"imperial" | "metric">(user?.profile?.units ?? "imperial");
  const current = user?.profile?.weight_kg;
  const [value, setValue] = useState(current ? weightValue(current, units).toFixed(1) : "");
  const [busy, setBusy] = useState(false);

  async function save() {
    const v = parseFloat(value);
    if (!v) return toast.show("Enter your weight", { icon: "alert-circle" });
    setBusy(true);
    try {
      await api.logWeight(weightToKg(v, units), date);
      if (units !== user?.profile?.units) await api.updateMe({ profile: { units } });
      track("weight_logged"); await refresh(); toast.show("Weight logged"); router.back();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Log Weight" onBack={() => router.back()} close subtitle={date ? new Date(date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : undefined} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }} keyboardShouldPersistTaps="handled">
        <Card style={{ gap: spacing.md }}>
          <Segmented options={[{ value: "imperial", label: "lb" }, { value: "metric", label: "kg" }]} value={units} onChange={u => { setUnits(u); if (value) setValue(weightValue(weightToKg(parseFloat(value), units), u).toFixed(1)); }} />
          <Field label={`Weight (${units === "metric" ? "kg" : "lb"})`} value={value} onChangeText={setValue} keyboardType="decimal-pad" autoFocus testID="weight-input" style={{ fontSize: fontSize.xxl, fontWeight: "800", height: 64, textAlign: "center" }} />
          {current && <Text style={styles.sub}>Last: {fmtWeight(current, units)}{user?.profile?.goal_weight_kg ? ` · Goal: ${fmtWeight(user.profile.goal_weight_kg, units)}` : ""}</Text>}
        </Card>
        <Button title="Save weight" onPress={save} loading={busy} size="lg" testID="weight-save" />
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({ sub: { fontSize: fontSize.sm, color: colors.textSecondary, fontWeight: "600", textAlign: "center" } });
