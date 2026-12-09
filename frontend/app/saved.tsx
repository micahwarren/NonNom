import React, { useCallback, useState } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter, useLocalSearchParams } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, Meal, SavedMeal } from "@/src/api";
import { Button, Card, EmptyState, ErrorState, IconButton, MealPicker, MEALS, ScreenHeader, Sheet, Skeleton, useToast } from "@/src/ui";
import { MacroLine, SourceTag } from "@/src/food-components";
import { track } from "@/src/analytics";
import { addingTo } from "./search";

export default function SavedMeals() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date, meal: mealParam } = useLocalSearchParams<{ date?: string; meal?: Meal }>(); // set when adding to another day / a chosen meal
  const withDate = (pathname: string) => (date || mealParam ? { pathname, params: { ...(date ? { date } : {}), ...(mealParam ? { meal: mealParam } : {}) } } : pathname) as any;
  const finish = () => (date ? router.back() : router.dismissTo("/(tabs)/log"));
  const toast = useToast();
  const [items, setItems] = useState<SavedMeal[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<SavedMeal | null>(null);
  const [logging, setLogging] = useState<SavedMeal | null>(null);
  const [meal, setMeal] = useState<Meal>(mealParam ?? "lunch");
  const [busy, setBusy] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const load = useCallback(async () => { setErr(null); try { setItems((await api.savedMeals()).items); } catch (e: any) { setErr(e.message); } }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function logNow(m: SavedMeal, withMeal?: Meal) {
    setBusy(true); setPendingId(m.id);
    try { await api.logSavedMeal(m.id, withMeal, date); track("meal_logged", { source: "saved" }); toast.show(`Logged ${m.name}`, { icon: "checkmark-circle" }); setLogging(null); finish(); }
    catch (e: any) { toast.show(e.message ?? "Couldn't log", { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function remove(m: SavedMeal) {
    setItems(x => (x ?? []).filter(i => i.id !== m.id)); setOpen(null);
    try { await api.deleteSavedMeal(m.id); } catch { load(); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Saved Meals" onBack={() => router.back()} subtitle={addingTo(mealParam, date)} />
      {err ? <ErrorState message={err} onRetry={load} /> : items === null ? (
        <View style={{ padding: spacing.lg, gap: spacing.md }}>{[0, 1, 2].map(i => <Skeleton key={i} height={132} radius={radius.lg} />)}</View>
      ) : items.length === 0 ? (
        <EmptyState icon="bookmark-outline" title="No saved meals yet" message="Save a meal and it lands here, ready to log in one tap." />
      ) : (
        <FlatList data={items} keyExtractor={i => i.id} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} renderItem={({ item, index }) => (
          <Card style={{ gap: spacing.sm }} testID={`saved-${index}`}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: spacing.sm }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.name}>{item.name}</Text>
                {!!item.description && <Text style={styles.desc} numberOfLines={2}>{item.description}</Text>}
              </View>
              <Text style={styles.cal}>{item.calories} <Text style={styles.kcal}>kcal</Text></Text>
            </View>
            <View style={styles.metaRow}>
              <MacroLine p={item.protein_g} c={item.carbs_g} f={item.fat_g} />
              {item.times_logged > 0 && <Text style={styles.meta}>Logged {item.times_logged}×</Text>}
            </View>
            <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "center", marginTop: spacing.xs }}>
              <Button title="Log now" size="sm" onPress={() => logNow(item, mealParam)} loading={busy && pendingId === item.id} disabled={busy} style={{ flex: 1 }} testID={`saved-log-${index}`} />
              <Button title="Choose meal" size="sm" variant="secondary" onPress={() => setLogging(item)} style={{ flex: 1 }} />
              <IconButton name="book-outline" size={38} color={colors.brandPrimary} bg={colors.surfaceTertiary} onPress={() => setOpen(item)} label="View recipe" />
            </View>
          </Card>
        )} />
      )}
      <Sheet visible={!!open} onClose={() => setOpen(null)} title={open?.name}>
        <RecipeBody s={open} />
        <Button title="Remove from saved" variant="ghost" icon="trash-outline" onPress={() => open && remove(open)} style={{ marginTop: spacing.sm }} />
      </Sheet>
      <Sheet visible={!!logging} onClose={() => setLogging(null)} title={`Log ${logging?.name ?? ""}`}>
        <MealPicker value={meal} onChange={setMeal} />
        <Button title={`Log to ${MEALS.find(m => m.value === meal)?.label.toLowerCase() ?? meal}`} onPress={() => logging && logNow(logging, meal)} loading={busy} style={{ marginTop: spacing.md }} />
      </Sheet>
    </View>
  );
}

// Ingredients and steps for a saved meal.
function RecipeBody({ s }: { s: SavedMeal | null }) {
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
      {!!s.recipe?.length && <Text style={[styles.secLabel, { marginTop: 4 }]}>Steps</Text>}
      {(s.recipe ?? []).map((step, i) => <View key={i} style={styles.step}><Text style={styles.stepNum}>{i + 1}</Text><Text style={styles.stepText}>{step}</Text></View>)}
      <View style={styles.noteRow}>
        <SourceTag source="ai_estimate" />
        <Text style={styles.note}>{s.calories} kcal · P {Math.round(s.protein_g)}g · C {Math.round(s.carbs_g)}g · F {Math.round(s.fat_g)}g per serving</Text>
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  name: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  desc: { fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 19 },
  metaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.sm },
  cal: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface },
  kcal: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  meta: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  secLabel: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  ingRow: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  ingAmount: { width: 120, fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface },
  ingItem: { flex: 1, fontSize: fontSize.sm, color: colors.textSecondary },
  noteRow: { alignItems: "center", gap: spacing.xs, marginTop: spacing.sm },
  note: { fontSize: fontSize.xs, color: colors.textSecondary, textAlign: "center" },
  step: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start", paddingVertical: 6 },
  stepNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.surfaceTertiary, textAlign: "center", lineHeight: 24, fontWeight: "800", fontSize: fontSize.xs, color: colors.onSurface },
  stepText: { flex: 1, fontSize: fontSize.sm, color: colors.onSurface, lineHeight: 20 },
});
