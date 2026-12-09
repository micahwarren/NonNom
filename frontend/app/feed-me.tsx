import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, Meal, Suggestion, Targets } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { BuddyAvatar } from "@/src/buddy";
import { Button, Card, ErrorState, Icon, MealPicker, ScreenHeader, Sheet, useToast } from "@/src/ui";
import { MacroLine, SourceTag } from "@/src/food-components";
import { track } from "@/src/analytics";

export default function FeedMe() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const toast = useToast();
  const { user, isPremium } = useAuth();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<{ remaining: Targets; suggestions: Suggestion[] } | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number | null } | null>(null); // free picks (logging an idea) — authoritative from /me/usage
  const [error, setError] = useState<{ msg: string; status: number } | null>(null);
  const [recipe, setRecipe] = useState<Suggestion | null>(null);
  const [logging, setLogging] = useState<Suggestion | null>(null);
  const [meal, setMeal] = useState<Meal>("lunch");
  const [busy, setBusy] = useState(false);
  const [logError, setLogError] = useState<{ msg: string; status: number } | null>(null); // shown inside the sheet: root toasts sit behind this native modal on iOS
  const [seen, setSeen] = useState<string[]>([]);
  const [saved, setSaved] = useState<string[]>([]);

  async function saveSuggestion(s: Suggestion) {
    if (saved.includes(s.name)) { toast.show("Already saved", { icon: "bookmark" }); return; }
    try { await api.saveMeal(s); setSaved(x => [...x, s.name]); track("meal_saved"); toast.show("Saved to your meals", { icon: "bookmark", actionTitle: "View", onAction: () => router.push("/saved") }); }
    catch (e: any) { toast.show(e.message ?? "Couldn't save", { icon: "alert-circle" }); }
  }

  const refreshUsage = () => { if (!isPremium) api.usage().then(u => setUsage(u.meal_recommendation ?? null)).catch(() => {}); };
  // Ideas are free to generate and refresh as often as you like; only logging one counts toward the free allowance.
  async function load(exclude: string[] = []) {
    setLoading(true); setError(null);
    try { const r = await api.feedMe(exclude); track("feed_me_used"); setData(r); setSeen(s => [...s, ...r.suggestions.map(x => x.name)].slice(-12)); }
    catch (e: any) {
      // Only quota/offline/timeout messages are safe to show verbatim; anything else (provider outage, proxy error page,
      // malformed body) gets one calm line. The real status is already logged by the api layer.
      const status = e.status ?? 0;
      const msg = status === 429 || status === 402 || status === 0 ? e.message : "Nom couldn't come up with a suggestion right now. Try again in a moment.";
      setError({ msg, status });
    } finally { setLoading(false); }
  }
  const picksLeft = !isPremium && usage?.limit != null ? Math.max(0, usage.limit - usage.used) : null;
  function openLog(s: Suggestion) {
    // Free picks used up → go straight to the Premium prompt (no failed request); Premium is unlimited.
    setLogError(picksLeft === 0 ? { msg: `You've used today's ${usage!.limit} free picks. Premium lets you log unlimited meal ideas.`, status: 402 } : null);
    setLogging(s);
  }
  useEffect(() => { load(); refreshUsage(); }, []);
  useEffect(() => { refreshUsage(); }, [isPremium]);

  async function logIt() {
    if (!logging) return;
    setBusy(true);
    try {
      await api.logSuggestion({ name: logging.name, calories: logging.calories, protein_g: logging.protein_g, carbs_g: logging.carbs_g, fat_g: logging.fat_g, serving_label: "1 serving", meal });
      track("meal_logged", { source: "feed_me" }); toast.show(`Logged ${logging.name}`); setLogging(null); router.dismissTo("/(tabs)/log");
    } catch (e: any) {
      setLogError({ msg: e.message, status: e.status ?? 0 }); refreshUsage(); // stays in the sheet so the reason is visible
    } finally { setBusy(false); }
  }

  const r = data?.remaining;
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="What should I eat?" onBack={() => router.back()} close subtitle="AI suggestions" />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }}>
        {r && (
          <Card style={styles.left} testID="feed-remaining">
            <Text style={styles.leftLabel} testID="feed-balance-label">Daily target balance</Text>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Big v={`${Math.abs(r.calories)}`} l={`kcal ${r.calories < 0 ? "over" : "left"}`} testID="feed-balance-calories" />
              <Big v={`${Math.abs(r.protein_g)}g`} l={`protein ${r.protein_g < 0 ? "over" : "left"}`} c={colors.protein} testID="feed-balance-protein" />
              <Big v={`${Math.abs(r.carbs_g)}g`} l={`carbs ${r.carbs_g < 0 ? "over" : "left"}`} c={colors.carbs} testID="feed-balance-carbs" />
              <Big v={`${Math.abs(r.fat_g)}g`} l={`fat ${r.fat_g < 0 ? "over" : "left"}`} c={colors.fat} testID="feed-balance-fat" />
            </View>
          </Card>
        )}
        {loading ? (
          <View style={{ alignItems: "center", gap: spacing.md, paddingVertical: spacing.xl }} testID="feed-loading">
            <BuddyAvatar state="doing_well" equipped={user?.buddy?.equipped} size={100} />
            <Text style={styles.status}>Buddy is thinking about what fits…</Text>
          </View>
        ) : error && !data ? (
          <Card><ErrorState title={error.status === 429 ? "That's plenty of ideas for today" : "Buddy is stumped"} message={error.msg} onRetry={error.status === 429 ? undefined : () => load()} /></Card>
        ) : (
          <>
            {data?.suggestions.map((s, i) => (
              <Card key={i} style={{ gap: spacing.sm }} testID={`suggestion-${i}`}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: spacing.sm }}>
                  <Text style={styles.name}>{s.name}</Text>
                  <Text style={styles.kcal}>{s.calories} <Text style={styles.kcalU}>kcal</Text></Text>
                </View>
                <MacroLine p={s.protein_g} c={s.carbs_g} f={s.fat_g} size={fontSize.sm} />
                <Text style={styles.desc}>{s.description}</Text>
                <View style={styles.reason}><Icon name="checkmark-circle" size={14} color={colors.success} /><Text style={styles.reasonText}>{s.reason}</Text></View>
                <View style={{ flexDirection: "row", gap: spacing.sm }}>
                  <Button title="Log this" size="sm" onPress={() => openLog(s)} style={{ flex: 1 }} testID={`log-suggestion-${i}`} />
                  <Button title="Recipe" size="sm" variant="secondary" onPress={() => setRecipe(s)} style={{ flex: 1 }} testID={`recipe-${i}`} />
                  <Button title="" icon={saved.includes(s.name) ? "bookmark" : "bookmark-outline"} size="sm" variant="secondary" onPress={() => saveSuggestion(s)} testID={`save-suggestion-${i}`} accessibilityLabel="Save meal" />
                </View>
              </Card>
            ))}
            {error?.status !== 429 && <Button title="Another suggestion" icon="refresh" variant="ghost" onPress={() => load(seen)} testID="feed-another" />}
            {error && <Text style={[styles.note, { color: colors.textSecondary, fontWeight: "700" }]} testID="feed-refresh-error">{error.msg}</Text>}
            {picksLeft !== null && usage?.limit != null && <Text style={styles.note} testID="feed-usage">{picksLeft > 0
              ? `Refresh ideas as often as you like. Logging an idea uses a free pick: ${picksLeft} of ${usage.limit} left today.`
              : `Refresh ideas as often as you like. You've used today's ${usage.limit} free picks — Premium gives unlimited.`}</Text>}
            {picksLeft === 0 && <Button title="Go Premium for unlimited picks" icon="sparkles" variant="secondary" onPress={() => router.push("/paywall")} testID="feed-go-premium" />}
            <View style={{ alignItems: "center", gap: 4 }}><SourceTag source="ai_estimate" /><Text style={styles.note}>Nutrition values are per-serving estimates. Nearby restaurant options aren’t available yet.</Text></View>
          </>
        )}
      </ScrollView>

      <Sheet visible={!!recipe} onClose={() => setRecipe(null)} title={recipe?.name}>
        <RecipeBody s={recipe} />
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
          <Button title="Log this meal" onPress={() => { if (recipe) openLog(recipe); setRecipe(null); }} style={{ flex: 1 }} />
          <Button title="Save" icon="bookmark-outline" variant="secondary" onPress={() => { if (recipe) { saveSuggestion(recipe); setRecipe(null); } }} />
        </View>
      </Sheet>
      <Sheet visible={!!logging} onClose={() => setLogging(null)} title={`Log ${logging?.name ?? ""}`}>
        <Text style={styles.desc}>{logging?.calories} kcal · estimated</Text>
        <Text style={[styles.leftLabel, { marginTop: spacing.sm }]}>Meal</Text>
        <MealPicker value={meal} onChange={setMeal} />
        {logError && (
          <View style={styles.logError} testID="feed-log-error">
            <Icon name={logError.status === 402 ? "lock-closed" : "alert-circle"} size={16} color={colors.textSecondary} />
            <Text style={styles.logErrorText}>{logError.msg}</Text>
          </View>
        )}
        {logError?.status === 402 && !isPremium
          ? <Button title="Try Premium" icon="sparkles" onPress={() => { setLogging(null); router.push("/paywall"); }} style={{ marginTop: spacing.md }} testID="feed-log-premium" />
          : <Button title={logError ? "Try again" : "Add to log"} onPress={logIt} loading={busy} style={{ marginTop: spacing.md }} testID="feed-confirm-log" />}
      </Sheet>
    </View>
  );
}

function Big({ v, l, c, testID }: { v: string; l: string; c?: string; testID: string }) {
  const { colors, styles } = useThemeStyles(createStyles);
  c ??= colors.onSurfaceInverse;
  return <View testID={testID}><Text style={[styles.big, { color: c }]}>{v}</Text><Text style={styles.bigL}>{l}</Text></View>;
}

export function RecipeBody({ s }: { s: Suggestion | null }) {
  const { styles } = useThemeStyles(createStyles);
  if (!s) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      {!!s.ingredients?.length && (
        <View style={{ gap: 6 }}>
          <Text style={styles.secLabel}>Ingredients{s.servings && s.servings > 1 ? ` · ${s.servings} servings` : ""}</Text>
          {s.ingredients.map((g, i) => (
            <View key={i} style={styles.ingRow}><Text style={styles.ingAmount}>{g.amount}</Text><Text style={styles.ingItem}>{g.item}</Text></View>
          ))}
        </View>
      )}
      <Text style={[styles.secLabel, { marginTop: 4 }]}>Steps</Text>
      {s.recipe.map((step, i) => <View key={i} style={styles.step}><Text style={styles.stepNum}>{i + 1}</Text><Text style={styles.stepText}>{step}</Text></View>)}
      <Text style={styles.note}>Estimated {s.calories} kcal · P {Math.round(s.protein_g)}g · C {Math.round(s.carbs_g)}g · F {Math.round(s.fat_g)}g per serving</Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  secLabel: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  ingRow: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  ingAmount: { width: 120, fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface },
  ingItem: { flex: 1, fontSize: fontSize.sm, color: colors.textSecondary },
  left: { backgroundColor: colors.surfaceInverse, borderColor: colors.surfaceInverse, gap: spacing.sm },
  leftLabel: { fontSize: fontSize.xs, fontWeight: "800", color: colors.onSurfaceInverse, opacity: 0.7, textTransform: "uppercase", letterSpacing: 0.5 },
  big: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurfaceInverse },
  bigL: { fontSize: fontSize.xs, color: colors.onSurfaceInverse, opacity: 0.7, fontWeight: "600" },
  status: { fontWeight: "700", color: colors.textSecondary },
  name: { flex: 1, fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  kcal: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  kcalU: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  desc: { fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 20 },
  reason: { flexDirection: "row", alignItems: "flex-start", gap: 6, backgroundColor: colors.success + "14", padding: spacing.sm, borderRadius: radius.md },
  reasonText: { flex: 1, fontSize: fontSize.xs, fontWeight: "700", color: colors.onSurface, lineHeight: 18 },
  note: { fontSize: fontSize.xs, color: colors.muted, textAlign: "center" },
  logError: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start", backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: spacing.md, marginTop: spacing.md },
  logErrorText: { flex: 1, fontSize: fontSize.sm, color: colors.onSurface, lineHeight: 20 },
  step: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start", paddingVertical: 6 },
  stepNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.surfaceTertiary, textAlign: "center", lineHeight: 24, fontWeight: "800", fontSize: fontSize.xs, color: colors.onSurface },
  stepText: { flex: 1, fontSize: fontSize.sm, color: colors.onSurface, lineHeight: 20 },
});
