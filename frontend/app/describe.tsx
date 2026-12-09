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
import { AiLogsMeter } from "@/src/ai-meter";
import { NomRow, nomMood } from "@/src/launch-ui";

const EXAMPLES = ["Two eggs, three strips of bacon and buttered toast", "Chicken rice bowl with avocado", "Large oat milk latte and a banana"];

export default function DescribeScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date, meal: mealParam } = useLocalSearchParams<{ date?: string; meal?: Meal }>(); // set when adding to another day / a chosen meal
  const withDate = (pathname: string) => (date || mealParam ? { pathname, params: { ...(date ? { date } : {}), ...(mealParam ? { meal: mealParam } : {}) } } : pathname) as any;
  // dismissTo pops this modal and switches the tab underneath; `replace` from a modal stacked a second "(tabs)" route
  // (the sequence that locks touches on iOS). When adding to another day, go back to that day's log.
  const finish = () => (date ? router.back() : router.dismissTo("/(tabs)/log"));
  const { user, isPremium } = useAuth();
  const nomName = user?.nom_name || "Nom";
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ title: string; items: AiItem[]; meal: Meal } | null>(null);
  const [error, setError] = useState<{ msg: string; status: number } | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number | null } | null>(null);
  useEffect(() => { api.usage().then(u => setUsage(u.ai_log)).catch(() => {}); }, [result, isPremium]);
  useEffect(() => { if (isPremium) setError(previous => previous?.status === 402 ? null : previous); }, [isPremium]);

  async function parse() {
    if (text.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const r = await api.describeMeal(text.trim());
      track("describe_meal_used", { items: r.items.length });
      setResult({ title: r.title, items: r.items, meal: r.suggested_meal });
    } catch (e: any) { setError({ msg: e.message, status: e.status ?? 0 }); } finally { setBusy(false); }
  }

  // Nom's cosmetic commentary on the current moment.
  const nom = error ? nomMood("sad", "slow_idle") : busy ? nomMood("energetic", "bounce", ["sparkles"]) : result ? nomMood("joyful", "celebrate") : nomMood("hungry", "idle", ["food_cue"]);
  const line = error ? "Hmm, I didn't catch that. Try different wording?" : busy ? "Reading… give me a second." : result ? `Found ${result.items.length} item${result.items.length === 1 ? "" : "s"}. Check my guesses?` : "Tell me what you ate, like you'd tell a friend.";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Describe Meal" onBack={() => router.back()} close subtitle={addingTo(mealParam, date)} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} keyboardShouldPersistTaps="handled">
        <NomRow nom={nom} line={line} equipped={user?.buddy?.equipped} testID="describe-nom" />
        {!result ? (
          <>
            {!isPremium && usage && usage.limit != null && <AiLogsMeter used={usage.used} limit={usage.limit} sharedWith="Scan" testID="describe-limit" />}
            <Card style={styles.inputCard}>
              <TextInput value={text} onChangeText={setText} multiline placeholder="What did you eat? Amounts help, like “a bowl of oatmeal with a banana”." placeholderTextColor={colors.muted} style={styles.input} maxLength={1000} testID="describe-input" autoFocus />
              <View style={styles.inputFooter}>
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.xs }}><Icon name="mic-outline" size={14} color={colors.textSecondary} /><Text style={styles.dictate}>Tap the keyboard mic to talk</Text></View>
                {text.length > 800 && <Text style={styles.count}>{text.length}/1000</Text>}
              </View>
            </Card>
            <Button title="Find my foods" icon="sparkles" onPress={parse} loading={busy} disabled={text.trim().length < 3} size="lg" testID="describe-submit" />
            {error && (
              error.status === 402 && !isPremium
                ? <Card style={{ padding: 0 }}><ErrorState title="You've used today's free AI logs" message={error.msg} onRetry={() => router.push("/paywall")} retryTitle="Go Premium" secondaryTitle="Search instead" onSecondary={() => router.replace(withDate("/search"))} /></Card>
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
            <ConfirmItems title={result.title} items={result.items} meal={mealParam ?? result.meal} source="describe" loggedDate={date} onDone={finish} onCancel={() => setResult(null)} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  inputCard: { padding: spacing.md, borderWidth: 1.5, borderColor: colors.border },
  input: { minHeight: 132, fontSize: fontSize.lg, color: colors.onSurface, textAlignVertical: "top", lineHeight: 26 },
  inputFooter: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: spacing.sm, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  dictate: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  count: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  examplesTitle: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, marginTop: spacing.sm, textTransform: "uppercase", letterSpacing: 0.5 },
  example: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 48 },
  exampleText: { flex: 1, fontSize: fontSize.sm, fontWeight: "600", color: colors.onSurface, lineHeight: 20 },
});
