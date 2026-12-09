import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Animated, { FadeInDown, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, shadow, spacing } from "@/src/theme";
import { BuddyAvatar } from "@/src/buddy";
import { CalorieRing } from "@/src/calorie-ring";
import { SoftBackdrop } from "@/src/launch-ui";
import { api, DaySummary } from "@/src/api";
import { takeHomeSummary } from "@/src/query-client";
import { useAuth } from "@/src/auth-context";
import { Button, Card, ErrorState, Icon, ProgressBar, Sheet, Skeleton, useToast } from "@/src/ui";
import { fmtNum, fmtWater } from "@/src/units";
import { track } from "@/src/analytics";
import { useBuddyReaction } from "@/src/buddy-reaction-context";
import { withReaction, nomFromLegacy } from "@/src/nom-state";

export default function Home() {
  const { colors, styles } = useThemeStyles(createStyles);
  const { width } = useWindowDimensions();
  const buddySize = Math.min(255, width - spacing.lg * 2);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { user, refresh } = useAuth();
  const { latest, active } = useBuddyReaction();
  // Warmed during the launch intro (see query-client.ts). When present, Home paints real data on its first frame.
  const [summary, setSummary] = useState<DaySummary | null>(() => takeHomeSummary(user?.id));
  const primed = useRef(summary !== null);
  const [loading, setLoading] = useState(summary === null);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [streakInfo, setStreakInfo] = useState(false);
  const [buddyInfo, setBuddyInfo] = useState(false);
  const units = user?.profile?.units ?? "imperial";
  const nomName = user?.nom_name ?? "Nom";
  const nom = withReaction(summary?.nom ?? nomFromLegacy(summary?.buddy.state ?? "neutral"), active);
  useEffect(() => {
    if (latest) setSummary(previous => ({ ...previous, ...latest.summary }));
  }, [latest]);

  // Nom voice line: one short mood-aware greeting per app open (cold start + return from background).
  const [voice, setVoice] = useState<string | null>(null);
  const spokeFor = useRef<string | null>(null);
  useEffect(() => {
    const lines = summary?.nom?.voiceLines;
    if (!lines?.length || spokeFor.current === summary?.date) return;
    spokeFor.current = summary?.date ?? "x";
    setVoice(lines[Math.floor(Math.random() * lines.length)]);
  }, [summary?.nom?.voiceLines, summary?.date]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", st => { if (st === "active") { spokeFor.current = null; load(); } });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!voice) return;
    const t = setTimeout(() => setVoice(null), 4500);
    return () => clearTimeout(t);
  }, [voice]);

  const load = useCallback(async () => {
    setErr(null);
    try { setSummary(await api.summaryToday()); } catch (e: any) { setErr(e.message ?? "Failed to load"); }
  }, []);

  useFocusEffect(useCallback(() => {
    // First focus after a warm launch: the summary is already fresh — skip the duplicate fetch.
    if (primed.current) primed.current = false; else load().finally(() => setLoading(false));
    refresh();
  }, [load]));

  async function onRefresh() { setRefreshing(true); await load(); setRefreshing(false); }

  // Water stepper: taps apply instantly (optimistic), then one request + ONE toast per burst of taps. Tapping "+" three
  // times quickly logs 750 mL once and says "Added 3 cups" — a single tap still gets its own toast.
  const waterPending = useRef(0);
  const waterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cupWord = (n: number) => `${n} ${n === 1 ? "cup" : "cups"}`;
  // Refresh from the server without clobbering taps that are still waiting to be flushed.
  const syncWater = useCallback(async () => {
    try { const fresh = await api.summaryToday(); setSummary({ ...fresh, water_ml: (fresh.water_ml ?? 0) + waterPending.current }); } catch {}
  }, []);
  const flushWater = useCallback(async () => {
    const delta = waterPending.current;
    waterPending.current = 0; waterTimer.current = null;
    if (!delta) return;
    const cupsN = Math.abs(delta) / 250;
    try {
      if (delta > 0) {
        const ids: string[] = [];
        for (let left = delta; left > 0; left -= 2000) ids.push((await api.logWater(Math.min(left, 2000))).id);
        track("water_logged", { ml: delta });
        toast.show(`Added ${cupWord(cupsN)} of water (${delta} mL)`, { icon: "water", actionTitle: "Undo", onAction: async () => { await Promise.all(ids.map(id => api.undoWater(id).catch(() => {}))); load(); } });
      } else {
        // Removing is a quiet correction: no toast, no Nom reaction — the counter simply drops.
        await api.removeWater(-delta);
        track("water_removed", { ml: -delta });
      }
      syncWater();
    } catch (e: any) { toast.show(e.message ?? "Couldn't update water", { icon: "alert-circle" }); syncWater(); }
  }, [load, syncWater, toast]);
  function quickWater(ml: number) {
    if (!summary) return;
    const current = (summary.water_ml ?? 0) + waterPending.current;
    if (ml < 0 && current <= 0) return;
    const applied = ml < 0 ? -Math.min(-ml, current) : ml;
    waterPending.current += applied;
    setSummary(s => (s ? { ...s, water_ml: Math.max(0, (s.water_ml ?? 0) + applied) } : s));
    if (waterTimer.current) clearTimeout(waterTimer.current);
    waterTimer.current = setTimeout(flushWater, 900);
  }
  useEffect(() => () => { if (waterTimer.current) { clearTimeout(waterTimer.current); flushWater(); } }, [flushWater]);

  const t = summary?.targets ?? user?.targets ?? { calories: 2000, protein_g: 150, carbs_g: 225, fat_g: 65, water_ml: 2500 };
  const eaten = summary?.calories_in ?? 0;
  const burned = summary?.calories_burned ?? 0;
  const adjustment = summary?.exercise_adjustment ?? 0; // 0 when "add exercise calories" is off
  const adjustedGoal = summary?.adjusted_calorie_goal ?? t.calories + adjustment;
  const remaining = adjustedGoal - eaten;
  const streak = summary?.streak_days ?? user?.streak_days ?? 0;
  const level = summary?.level ?? user?.level ?? 1;
  const leveledToday = summary?.leveled_today ?? user?.leveled_today ?? false;
  const freeze = summary?.streak_freeze ?? user?.streak_freeze;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const firstName = user?.name?.trim().split(" ")[0];
  const ringSize = Math.min(150, Math.round(width * 0.38));
  const cups = Math.min(10, Math.max(1, Math.round(t.water_ml / 250)));
  const cupsDone = Math.min(cups, Math.floor((summary?.water_ml ?? 0) / 250));

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <SoftBackdrop />
      <ScrollView testID="home-scroll" contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.md }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brandPrimary} />}>
        {/* Header: greeting + date · friends · streak */}
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.date} testID="home-date">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</Text>
            <Text style={styles.greeting} testID="home-greeting" numberOfLines={1}>{greeting}{firstName ? `, ${firstName}` : ""}</Text>
          </View>
          <Pressable style={styles.iconBtn} onPress={() => router.push("/friends")} accessibilityLabel="Friends" testID="friends-btn"><Icon name="people-outline" size={20} color={colors.onSurface} /></Pressable>
          <Pressable style={styles.streak} testID="streak-chip" onPress={() => setStreakInfo(true)} accessibilityLabel={`${streak} day streak`}>
            <Icon name="flame" size={16} color={colors.brandPrimary} />
            <Text style={styles.streakText}>{streak}</Text>
            {freeze?.available && <Icon name="shield-checkmark" size={14} color={colors.water} />}
          </Pressable>
        </View>

        {/* Buddy hero */}
        {loading ? (
          <View style={{ alignItems: "center", gap: spacing.md, paddingVertical: spacing.lg }}><Skeleton height={buddySize} width={buddySize} radius={buddySize / 2} /><Skeleton height={22} width={160} /><Skeleton height={16} width={260} /></View>
        ) : err ? (
          <ErrorState message={err} onRetry={() => { setLoading(true); load().finally(() => setLoading(false)); }} title="Couldn't load your day" />
        ) : (
          <View style={styles.hero}>
            {voice && <Animated.View entering={FadeInDown.duration(220)} exiting={FadeOut.duration(180)} style={styles.bubble} testID="nom-voice-bubble" accessibilityLiveRegion="polite">
              <Text style={styles.bubbleText}>{voice}</Text>
              <View style={styles.bubbleTail} />
            </Animated.View>}
            <Pressable onPress={() => router.push("/customize")} accessibilityRole="button" accessibilityLabel={`Customize ${nomName}`} testID="buddy-hero" style={styles.stage}>
              <View style={[styles.ring, { width: buddySize * 1.18, height: buddySize * 1.18, borderRadius: buddySize * 0.59 }]} />
              <View style={[styles.ring, { width: buddySize * 1.08, height: buddySize * 1.08, borderRadius: buddySize * 0.54, opacity: 0.6, backgroundColor: colors.surfaceSecondary }]} />
              <BuddyAvatar nom={nom} reactionKey={active?.id} equipped={user?.buddy?.equipped} size={buddySize} level={level} testID="home-buddy-avatar" />
            </Pressable>
            <View style={styles.levelPill} testID="level-pill">
              <Icon name="star" size={12} color={colors.premium} />
              <Text style={styles.levelText}>Level {level}</Text>
              <Text style={styles.levelSub}>{leveledToday ? "· leveled up today" : "· log today to level up"}</Text>
            </View>
            {!!summary?.moods?.length && <View style={styles.moodRow} testID="home-mood-row"><Icon name="heart" size={12} color={colors.brandPrimary} /><Text style={styles.moodText}>Feeling {summary.moods.map(m => m.replace("low_energy", "tired").replace(/_/g, " ")).join(" · ")}</Text></View>}
            <View style={styles.headlineRow}>
              <View style={styles.infoSpacer} />
              <Text style={styles.headline} testID="buddy-headline">{summary?.buddy.headline}</Text>
              <Pressable testID="buddy-info-button" onPress={() => setBuddyInfo(true)} accessibilityRole="button" accessibilityLabel={`Why ${nomName} feels this way`} style={styles.infoButton}>
                <Icon name="information-circle-outline" size={15} color={colors.textSecondary} />
              </Pressable>
            </View>
          </View>
        )}

        {/* Calories */}
        <Card style={styles.calCard} testID="calorie-card">
          {loading && !summary ? (
            <View style={styles.calRow} testID="calorie-skeleton">
              <Skeleton height={ringSize} width={ringSize} radius={ringSize / 2} />
              <View style={[styles.calSide, { gap: spacing.sm }]}><Skeleton height={16} width={130} /><Skeleton height={14} width={90} /><Skeleton height={14} /><Skeleton height={14} /><Skeleton height={14} /></View>
            </View>
          ) : (
          <View style={styles.calRow}>
            <CalorieRing eaten={eaten} goal={adjustedGoal} remaining={remaining} size={ringSize} testID="calorie-ring" />
            <View style={styles.calSide}>
              <Text style={styles.calSmall} testID="stat-calories">{fmtNum(eaten)} eaten{burned > 0 ? ` · ${fmtNum(burned)} burned` : ""}</Text>
              <Text style={styles.calGoal} testID="stat-goal">{adjustment > 0 ? `Goal ${fmtNum(t.calories)} + ${fmtNum(adjustment)} exercise = ${fmtNum(adjustedGoal)}` : `Goal ${fmtNum(t.calories)}`}</Text>
              <View style={styles.macroStack}>
                {([["Protein", summary?.protein_g ?? 0, t.protein_g, colors.protein, "macro-protein"], ["Carbs", summary?.carbs_g ?? 0, t.carbs_g, colors.carbs, "macro-carbs"], ["Fat", summary?.fat_g ?? 0, t.fat_g, colors.fat, "macro-fat"]] as [string, number, number, string, string][]).map(([label, v, target, c, tid]) => (
                  <View key={label} style={{ gap: 4 }} testID={tid}>
                    <View style={styles.rowBetween}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><View style={[styles.macroDot, { backgroundColor: c }]} /><Text style={styles.macroLabel}>{label}</Text></View>
                      <Text style={styles.macroVal}>{Math.round(v)}<Text style={styles.macroTarget}>/{target}g</Text></Text>
                    </View>
                    <ProgressBar value={v / Math.max(target, 1)} color={c} height={6} />
                  </View>
                ))}
              </View>
            </View>
          </View>
          )}
          {remaining < 0 && <Text style={styles.overNote}>{fmtNum(-remaining)} kcal over target. Tomorrow's a fresh start.</Text>}
        </Card>

        {/* Water */}
        <Card style={styles.waterCard} testID="water-card">
          <View style={styles.waterIcon}><Icon name="water" size={18} color={colors.water} /></View>
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={styles.waterVal} testID="water-value">{fmtWater(summary?.water_ml ?? 0, units)} <Text style={styles.calGoal}>/ {fmtWater(t.water_ml, units)}</Text></Text>
            <View style={styles.cups} accessibilityElementsHidden>{Array.from({ length: cups }).map((_, i) => <View key={i} style={[styles.cup, i < cupsDone && styles.cupOn]} />)}</View>
          </View>
          <View style={styles.waterStepper} testID="water-stepper">
            <Pressable testID="water-remove-cup" disabled={!summary || (summary.water_ml ?? 0) <= 0} onPress={() => quickWater(-250)} hitSlop={6} style={({ pressed }) => [styles.waterStepBtn, pressed && { opacity: 0.6 }, (!summary || (summary.water_ml ?? 0) <= 0) && { opacity: 0.35 }]} accessibilityRole="button" accessibilityLabel="Remove one cup of water, 250 milliliters">
              <Icon name="remove" size={18} color={colors.onSurface} />
            </Pressable>
            <Pressable testID="water-add-cup" disabled={!summary} onPress={() => quickWater(250)} style={({ pressed }) => [styles.waterBtn, pressed && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel="Add one cup of water, 250 milliliters">
              <Text style={styles.waterBtnText}>+ 1 cup</Text>
            </Pressable>
          </View>
        </Card>

        {/* Actions */}
        <Pressable testID="feed-me-cta" onPress={() => router.push("/feed-me")} style={({ pressed }) => [styles.feedMe, pressed && { opacity: 0.9, transform: [{ scale: 0.985 }] }]} accessibilityRole="button">
          <View pointerEvents="none" style={styles.feedGlow} />
          <View pointerEvents="none" style={styles.feedGlow2} />
          <View style={styles.feedIcon}><Icon name="sparkles" size={20} color={colors.onSurfaceInverse} /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.feedTitle}>What should I eat?</Text>
            <Text style={styles.feedSub}>Ideas that fit what you have left today</Text>
          </View>
          <Icon name="chevron-forward" size={18} color={colors.onSurfaceInverse} />
        </Pressable>
      </ScrollView>

      <Sheet visible={buddyInfo} onClose={() => setBuddyInfo(false)} title={summary?.buddy.headline} testID="buddy-info-sheet">
        <Text style={styles.message} testID="buddy-message">{summary?.buddy.message}</Text>
        <Button title="Got it" onPress={() => setBuddyInfo(false)} testID="buddy-info-close" style={{ marginTop: spacing.md }} />
      </Sheet>
      <Sheet visible={streakInfo} onClose={() => setStreakInfo(false)} title={`${streak}-day streak`}>
        <Text style={styles.infoText}>{`Log at least one food a day to keep your streak going. Missing a day never erases the progress you’ve made, and your weekly Streak Freeze can protect one missed day. ${nomName} also levels up once per logged day.`}</Text>
        <View style={styles.freezeRow} testID="streak-freeze-status">
          <Icon name="shield-checkmark" size={20} color={freeze?.available ? colors.water : colors.muted} />
          <View style={{ flex: 1 }}>
            <Text style={styles.freezeTitle}>Streak Freeze {freeze?.available ? "ready" : "used this week"}</Text>
            <Text style={styles.infoText}>{freeze?.available ? "If you miss one day this week, your streak is protected automatically." : `Protected ${freeze?.used_on ?? "a missed day"}. A new freeze arrives in ${freeze?.resets_in_days ?? 7} day${(freeze?.resets_in_days ?? 7) === 1 ? "" : "s"}.`}</Text>
          </View>
        </View>
        <Button title="See achievements" variant="secondary" onPress={() => { setStreakInfo(false); router.push("/achievements"); }} style={{ marginTop: spacing.md }} />
      </Sheet>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl },
  headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  date: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.8 },
  greeting: { fontSize: fontSize.xl, color: colors.onSurface, fontWeight: "800", letterSpacing: -0.5, marginTop: 2 },
  stage: { alignItems: "center", justifyContent: "center" },
  ring: { position: "absolute", backgroundColor: colors.surfaceTertiary, opacity: 0.55 },
  iconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  streak: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: colors.surfaceTertiary, paddingHorizontal: spacing.md, height: 40, borderRadius: radius.pill },
  streakText: { fontWeight: "800", fontSize: fontSize.md, color: colors.onSurface },
  hero: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm },
  bubble: { maxWidth: 300, backgroundColor: colors.surfaceInverse, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.lg, marginBottom: -spacing.xs, alignItems: "center", zIndex: 2 },
  bubbleText: { color: colors.onSurfaceInverse, fontWeight: "700", fontSize: fontSize.sm, textAlign: "center" },
  bubbleTail: { position: "absolute", bottom: -6, width: 12, height: 12, backgroundColor: colors.surfaceInverse, transform: [{ rotate: "45deg" }], borderRadius: 2 },
  levelPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: spacing.md, height: 30, borderRadius: radius.pill, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  levelText: { fontWeight: "800", fontSize: fontSize.sm, color: colors.onSurface },
  levelSub: { fontWeight: "600", fontSize: fontSize.xs, color: colors.textSecondary },
  moodRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  moodText: { fontSize: fontSize.xs, fontWeight: "700", color: colors.textSecondary, textTransform: "capitalize" },
  headlineRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", width: "100%" },
  infoSpacer: { width: 44, height: 44 },
  infoButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headline: { flexShrink: 1, fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, textAlign: "center", letterSpacing: -0.5 },
  message: { fontSize: fontSize.md, color: colors.textSecondary, lineHeight: 22, textAlign: "center", paddingHorizontal: spacing.md },
  calCard: { gap: spacing.md, ...shadow.card },
  calRow: { flexDirection: "row", alignItems: "center", gap: spacing.lg },
  calSide: { flex: 1, gap: 2 },
  macroStack: { gap: spacing.sm, marginTop: spacing.sm },
  macroDot: { width: 7, height: 7, borderRadius: 4 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  calSmall: { fontSize: fontSize.sm, color: colors.onSurface, fontWeight: "700" },
  calGoal: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600", marginTop: 2 },
  overNote: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  macroLabel: { fontSize: fontSize.xs, fontWeight: "700", color: colors.textSecondary },
  macroVal: { fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface },
  macroTarget: { fontSize: fontSize.xs, fontWeight: "600", color: colors.muted },
  waterCard: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.md },
  waterIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: colors.water + "18", alignItems: "center", justifyContent: "center" },
  waterVal: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  cups: { flexDirection: "row", gap: 4, flexWrap: "wrap" },
  cup: { width: 14, height: 8, borderRadius: 3, backgroundColor: colors.surfaceTertiary },
  cupOn: { backgroundColor: colors.water },
  waterBtn: { height: 44, paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.water + "18", alignItems: "center", justifyContent: "center" },
  waterStepper: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  waterStepBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  waterBtnText: { fontWeight: "800", color: colors.onSurface, fontSize: fontSize.sm },
  feedMe: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: colors.surfaceInverse, borderRadius: radius.xl, padding: spacing.lg, overflow: "hidden", ...shadow.raised },
  feedGlow: { position: "absolute", top: -60, right: -30, width: 150, height: 130, borderRadius: 75, backgroundColor: colors.brandPrimary, opacity: 0.3 },
  feedGlow2: { position: "absolute", bottom: -70, left: 90, width: 140, height: 120, borderRadius: 70, backgroundColor: colors.protein, opacity: 0.22 },
  feedIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" },
  feedTitle: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurfaceInverse },
  feedSub: { fontSize: fontSize.xs, color: colors.onSurfaceInverse, opacity: 0.75, marginTop: 2 },
  infoText: { fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 22 },
  freezeRow: { flexDirection: "row", gap: spacing.md, alignItems: "flex-start", marginTop: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface },
  freezeTitle: { fontWeight: "800", color: colors.onSurface, fontSize: fontSize.sm, marginBottom: 2 },
});
