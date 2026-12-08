import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { AiItem, api, Meal } from "@/src/api";
import { Button, Card, ErrorState, Icon, ScreenHeader } from "@/src/ui";
import { ConfirmItems } from "@/src/food-components";
import { track } from "@/src/analytics";
import { useAuth } from "@/src/auth-context";
import { addingTo } from "./search";

const EXAMPLES = ["Two eggs, three strips of bacon and buttered toast", "Chicken rice bowl with avocado", "Large oat milk latte and a banana"];

export default function DescribeScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date, meal: mealParam } = useLocalSearchParams<{ date?: string; meal?: Meal }>(); // set when adding to another day / a chosen meal
  const withDate = (pathname: string) => (date || mealParam ? { pathname, params: { ...(date ? { date } : {}), ...(mealParam ? { meal: mealParam } : {}) } } : pathname) as any;
  const finish = () => (date ? router.back() : router.replace("/(tabs)/log"));
  const { user, isPremium } = useAuth();
  const nomName = user?.nom_name || "Nom";
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ items: AiItem[]; meal: Meal } | null>(null);
  const [error, setError] = useState<{ msg: string; status: number } | null>(null);
  useEffect(() => { if (isPremium) setError(previous => previous?.status === 402 ? null : previous); }, [isPremium]);

  async function parse() {
    if (text.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const r = await api.describeMeal(text.trim());
      track("describe_meal_used", { items: r.items.length });
      setResult({ items: r.items, meal: r.suggested_meal });
    } catch (e: any) { setError({ msg: e.message, status: e.status ?? 0 }); } finally { setBusy(false); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Describe Meal" onBack={() => router.back()} close subtitle={addingTo(mealParam, date)} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} keyboardShouldPersistTaps="handled">
        {!result ? (
          <>
            <Card style={{ padding: spacing.md }}>
              <TextInput value={text} onChangeText={setText} multiline placeholder="What did you eat? Amounts help, like “a bowl of oatmeal with a banana”." placeholderTextColor={colors.muted} style={styles.input} maxLength={1000} testID="describe-input" autoFocus />
              <View style={styles.inputFooter}>
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.xs }}><Icon name="mic-outline" size={14} color={colors.textSecondary} /><Text style={styles.dictate}>Tap the keyboard mic to talk</Text></View>
                {text.length > 800 && <Text style={styles.count}>{text.length}/1000</Text>}
              </View>
            </Card>
            <Button title="Find my foods" icon="sparkles" onPress={parse} loading={busy} disabled={text.trim().length < 3} size="lg" testID="describe-submit" />
            {busy && <Text style={styles.status}>{nomName} is reading your meal…</Text>}
            {error && (
              error.status === 402 && !isPremium
                ? <Card style={{ padding: 0 }}><ErrorState title="You've used today's free estimates" message={error.msg} onRetry={() => router.push("/paywall")} retryTitle="Go Premium" secondaryTitle="Search instead" onSecondary={() => router.replace(withDate("/search"))} /></Card>
                : <Card style={{ padding: 0 }}><ErrorState title={`${nomName} couldn't read that`} message={error.msg} onRetry={parse} secondaryTitle="Search instead" onSecondary={() => router.replace(withDate("/search"))} /></Card>
            )}
            {!text.trim() && (
              <View style={{ gap: spacing.sm }}>
                <Text style={styles.examplesTitle}>Try something like</Text>
                {EXAMPLES.map(e => (
                  <Pressable key={e} onPress={() => setText(e)} accessibilityRole="button" style={({ pressed }) => [styles.example, pressed && { opacity: 0.7 }]}>
                    <Text style={styles.exampleText}>{e}</Text>
                    <Icon name="arrow-up-circle-outline" size={18} color={colors.brandPrimary} />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        ) : (
          <>
            <Text style={styles.found}>{nomName} found {result.items.length} item{result.items.length === 1 ? "" : "s"}</Text>
            <ConfirmItems items={result.items} meal={mealParam ?? result.meal} source="describe" loggedDate={date} onDone={finish} onCancel={() => setResult(null)} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  input: { minHeight: 120, fontSize: fontSize.md, color: colors.onSurface, textAlignVertical: "top", lineHeight: 22 },
  inputFooter: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: spacing.sm },
  dictate: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  count: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  status: { textAlign: "center", color: colors.textSecondary, fontWeight: "700" },
  examplesTitle: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, marginTop: spacing.sm, textTransform: "uppercase", letterSpacing: 0.5 },
  example: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 48 },
  exampleText: { flex: 1, fontSize: fontSize.sm, fontWeight: "600", color: colors.onSurface, lineHeight: 20 },
  found: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface },
});
