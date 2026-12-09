import React, { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, FoodDay, FoodEntry, Meal } from "@/src/api";
import { Card, ErrorState, Icon, LoadingState, MEALS, ProgressBar } from "@/src/ui";
import { EditFoodSheet, FoodRow } from "@/src/food-components";
import { addDaysISO, dayName, todayISO } from "@/src/units";
import { useAddSheet } from "@/src/add-sheet";
import { MoodCheckinCard } from "@/src/mood-checkin";
import { useAuth } from "@/src/auth-context";

export default function LogScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { open: openAddSheet, setViewDate } = useAddSheet();
  const { user } = useAuth();
  const params = useLocalSearchParams<{ date?: string }>();
  const date = params.date ?? todayISO();
  const isToday = date === todayISO();
  const tomorrow = addDaysISO(todayISO(), 1);
  const canGoForward = date < tomorrow; // food can be planned up to tomorrow
  const goDay = (d: string) => router.setParams({ date: d === todayISO() ? undefined : d } as any);
  const [day, setDay] = useState<FoodDay | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<FoodEntry | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try { setDay(await api.foodDay(isToday ? undefined : date)); } catch (e: any) { setErr(e.message); }
  }, [date, isToday]);
  useFocusEffect(useCallback(() => { load().finally(() => setLoading(false)); }, [load]));
  // While another day is on screen, the + button adds to that day.
  useFocusEffect(useCallback(() => { setViewDate(isToday ? null : date); return () => setViewDate(null); }, [date, isToday, setViewDate]));

  // "Add food" under a meal opens every way to add food, preset to that meal and the day on screen.
  const goAdd = (meal: Meal) => openAddSheet({ meal });
  const totals = day?.totals;
  const calTarget = user?.targets?.calories ?? 2000;
  const share = (totals?.calories ?? 0) / Math.max(calTarget, 1);
  const MEAL_TINT: Record<string, string> = { breakfast: colors.carbs, lunch: colors.brandPrimary, dinner: colors.protein, snacks: colors.fat };
  // AI meals are logged as one entry with ingredients; they open their own screen (app/meal.tsx).
  const openEntry = (it: FoodEntry) => it.ingredients?.length ? router.push({ pathname: "/meal", params: { id: it.id, ...(isToday ? {} : { date }) } } as any) : setEditing(it);

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.md }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.brandPrimary} />} testID="log-scroll">
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{dayName(date)}</Text>
            <Text style={styles.sub}>{new Date(date + "T12:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric" })}</Text>
          </View>
          <View style={styles.dayPill}>
            <Pressable onPress={() => goDay(addDaysISO(date, -1))} hitSlop={6} style={styles.dayBtn} accessibilityRole="button" accessibilityLabel="Previous day" testID="log-prev-day">
              <Icon name="chevron-back" size={18} color={colors.onSurface} />
            </Pressable>
            {!isToday && (
              <Pressable onPress={() => goDay(todayISO())} hitSlop={4} accessibilityRole="button" accessibilityLabel="Go to today" testID="log-today">
                <Text style={styles.todayText}>Today</Text>
              </Pressable>
            )}
            <Pressable onPress={() => canGoForward && goDay(addDaysISO(date, 1))} disabled={!canGoForward} hitSlop={6} style={[styles.dayBtn, !canGoForward && { opacity: 0.3 }]} accessibilityRole="button" accessibilityLabel="Next day" testID="log-next-day">
              <Icon name="chevron-forward" size={18} color={colors.onSurface} />
            </Pressable>
          </View>
        </View>

        <Card style={styles.summary} testID="log-summary">
          <View style={styles.statsRow}>
            <Stat label="Calories" value={Math.round(totals?.calories ?? 0).toLocaleString()} unit="kcal" />
            <View style={styles.vdiv} />
            <Stat label="Protein" value={`${Math.round(totals?.protein_g ?? 0)}`} unit="g" color={colors.protein} />
            <View style={styles.vdiv} />
            <Stat label="Logged" value={`${day?.count ?? 0}`} unit={day?.count === 1 ? "food" : "foods"} />
          </View>
          <View style={styles.targetRow}>
            <ProgressBar value={share} color={share > 1 ? colors.carbs : colors.brandPrimary} height={6} />
            <Text style={styles.targetText}>{Math.round(Math.min(999, share * 100))}% of {calTarget.toLocaleString()} kcal</Text>
          </View>
        </Card>

        {isToday && <MoodCheckinCard />}

        {loading ? <LoadingState rows={3} /> : err ? <ErrorState message={err} onRetry={load} /> : (
          <>
            {MEALS.map(m => {
              const items = day?.meals[m.value] ?? [];
              const kcal = items.reduce((a, i) => a + i.calories, 0);
              return (
                <Card key={m.value} style={styles.mealCard} testID={`meal-section-${m.value}`}>
                  <View style={styles.mealHeader}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <View style={[styles.mealIcon, { backgroundColor: MEAL_TINT[m.value] + "22" }]}><Icon name={m.icon} size={18} color={MEAL_TINT[m.value]} /></View>
                      <View>
                        <Text style={styles.mealTitle}>{m.label}</Text>
                        {items.length > 0 && <Text style={styles.mealSub}>{items.length} item{items.length === 1 ? "" : "s"}</Text>}
                      </View>
                    </View>
                    {items.length > 0 && <View style={styles.kcalPill}><Text style={styles.mealKcal}>{Math.round(kcal).toLocaleString()} kcal</Text></View>}
                  </View>
                  {items.map(it => <FoodRow key={it.id} item={it} onPress={() => openEntry(it)} testID={`food-row-${it.id}`} />)}
                  <Pressable onPress={() => goAdd(m.value)} style={({ pressed }) => [styles.addFood, items.length > 0 && styles.addFoodDivider, pressed && { opacity: 0.7 }]} testID={`add-food-${m.value}`} accessibilityRole="button" accessibilityLabel={`Add food to ${m.label}`}>
                    <Icon name="add-circle" size={20} color={colors.brandPrimary} />
                    <Text style={styles.addFoodText}>Add food</Text>
                  </Pressable>
                </Card>
              );
            })}
          </>
        )}
      </ScrollView>
      <EditFoodSheet item={editing} onClose={() => setEditing(null)} onChanged={load} date={isToday ? undefined : date} />
    </View>
  );
}

function Stat({ label, value, unit, color }: { label: string; value: string; unit: string; color?: string }) {
  const { colors, styles } = useThemeStyles(createStyles);
  color ??= colors.onSurface;
  return (
    <View style={{ flex: 1, alignItems: "center" }}>
      <Text style={[styles.statV, { color }]} numberOfLines={1} adjustsFontSizeToFit>{value}<Text style={styles.statU}> {unit}</Text></Text>
      <Text style={styles.statL}>{label}</Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl },
  headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dayPill: { flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: colors.surfaceSecondary, borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 4, height: 40 },
  dayBtn: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  todayText: { fontSize: fontSize.sm, fontWeight: "800", color: colors.brandPrimary, paddingHorizontal: 6 },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface, letterSpacing: -0.5 },
  sub: { fontSize: fontSize.sm, color: colors.textSecondary, fontWeight: "600", marginTop: 2 },
  summary: { paddingVertical: spacing.md, paddingHorizontal: spacing.sm, gap: spacing.md },
  statsRow: { flexDirection: "row", alignItems: "center" },
  targetRow: { gap: 6, paddingHorizontal: spacing.sm },
  targetText: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "700", textAlign: "right" },
  vdiv: { width: 1, height: 32, backgroundColor: colors.divider },
  statV: { fontSize: fontSize.xl, fontWeight: "800" },
  statU: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  statL: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.4, marginTop: 2 },
  mealCard: { padding: 0, overflow: "hidden" },
  mealHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xs },
  mealIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  mealSub: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600", marginTop: 1 },
  kcalPill: { backgroundColor: colors.surfaceTertiary, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 4 },
  mealTitle: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  mealKcal: { fontSize: fontSize.xs, fontWeight: "800", color: colors.onSurface, fontVariant: ["tabular-nums"] },
  addFood: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 48 },
  addFoodDivider: { borderTopWidth: 1, borderTopColor: colors.divider },
  addFoodText: { fontWeight: "700", color: colors.brandPrimary, fontSize: fontSize.sm },
});
