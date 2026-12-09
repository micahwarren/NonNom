import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, spacing } from "@/src/theme";
import { AiItem, api, Meal } from "@/src/api";
import { Button, Card, Chip, ErrorState, Icon, ScreenHeader } from "@/src/ui";
import { ConfirmItems } from "@/src/food-components";
import { track } from "@/src/analytics";
import { useAuth } from "@/src/auth-context";
import { AiLogsMeter } from "@/src/ai-meter";
import { NomRow, nomMood } from "@/src/launch-ui";

const EXAMPLES = ["Two eggs, three strips of bacon, toast with butter", "Chicken rice bowl with avocado", "Large latte with oat milk and a banana"];

export default function DescribeScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { user, isPremium } = useAuth();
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
  const line = error ? "Hmm, I didn't catch that one. Try a different wording?" : busy ? "Reading… give me a second." : result ? `Found ${result.items.length} item${result.items.length === 1 ? "" : "s"} — check my guesses?` : "Tell me what you ate — like you'd tell a friend.";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Describe Meal" onBack={() => router.back()} close subtitle="AI estimate" />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} keyboardShouldPersistTaps="handled">
        <NomRow nom={nom} line={line} equipped={user?.buddy?.equipped} testID="describe-nom" />
        {!result ? (
          <>
            {!isPremium && usage && usage.limit != null && <AiLogsMeter used={usage.used} limit={usage.limit} sharedWith="Scan" testID="describe-limit" />}
            <Card style={styles.inputCard}>
              <TextInput value={text} onChangeText={setText} multiline placeholder="I ate two eggs, three strips of bacon, toast with butter, and a protein shake…" placeholderTextColor={colors.muted} style={styles.input} testID="describe-input" autoFocus />
              <View style={styles.inputFooter}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Icon name="mic-outline" size={14} color={colors.muted} /><Text style={styles.dictate}>Use your keyboard's dictation key to speak</Text></View>
                <Text style={styles.count}>{text.length}/1000</Text>
              </View>
            </Card>
            <Button title="Find my foods" icon="sparkles" onPress={parse} loading={busy} disabled={text.trim().length < 3} size="lg" testID="describe-submit" />
            {busy && <Text style={styles.status}>Buddy is reading your meal…</Text>}
            {error && (
              error.status === 402 && !isPremium
                ? <Card><ErrorState title="Nom used today's free AI logs" message={error.msg} onRetry={() => router.push("/paywall")} secondaryTitle="Search instead" onSecondary={() => router.replace("/search")} /></Card>
                : <Card><ErrorState title="Buddy couldn't understand that" message={error.msg} onRetry={parse} secondaryTitle="Enter manually" onSecondary={() => router.replace("/search")} /></Card>
            )}
            <Text style={styles.examplesTitle}>Try something like</Text>
            <View style={styles.examples}>{EXAMPLES.map(e => <Chip key={e} label={e} icon="chatbubble-ellipses-outline" onPress={() => setText(e)} />)}</View>
          </>
        ) : (
          <>
            <Text style={styles.found}>We found {result.items.length} item{result.items.length === 1 ? "" : "s"}</Text>
            {/* dismissTo pops this modal and switches the tab underneath. `replace` from a modal created a second "(tabs)"
                route on top of the first (modal dismiss + card push at once) — the sequence that locks touches on iOS. */}
            <ConfirmItems title={result.title} items={result.items} meal={result.meal} source="describe" onDone={() => router.dismissTo("/(tabs)/log")} onCancel={() => setResult(null)} />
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
  dictate: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  count: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600", fontVariant: ["tabular-nums"] },
  status: { textAlign: "center", color: colors.textSecondary, fontWeight: "700" },
  examplesTitle: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, marginTop: spacing.sm, textTransform: "uppercase", letterSpacing: 0.8 },
  examples: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  found: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, letterSpacing: -0.4 },
});
