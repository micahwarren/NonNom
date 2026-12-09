import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import Animated, { FadeOut, ZoomIn } from "react-native-reanimated";
import { useThemeStyles, useTheme, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { haptic } from "@/src/launch-ui";
import { api, Cosmetic, Equipped } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { BuddyAvatar, DEFAULT_EQUIPPED } from "@/src/buddy";
import { nomFromLegacy, NomState } from "@/src/nom-state";
import { Button, ErrorState, Icon, LoadingState, PremiumBadge, ProgressBar, ScreenHeader, Segmented, Sheet, useToast } from "@/src/ui";
import { track } from "@/src/analytics";

const CATS: { key: keyof Equipped; label: string }[] = [
  { key: "shape", label: "Noms" },
  { key: "skin", label: "Skin" }, { key: "hat", label: "Hats" }, { key: "glasses", label: "Glasses" },
  { key: "accessory", label: "Accessories" }, { key: "outfit", label: "Outfits" }, { key: "shoes", label: "Shoes" }, { key: "effect", label: "Effects" }, { key: "background", label: "Backgrounds" },
];

export default function Customize() {
  const { colors, styles } = useThemeStyles(createStyles);
  const { width } = useWindowDimensions();
  const columns = width >= 600 ? 5 : 3;
  const tileWidth = (width - spacing.lg * 2 - spacing.sm * (columns - 1)) / columns;
  const router = useRouter();
  const toast = useToast();
  const { user, refresh, isPremium } = useAuth();
  const [items, setItems] = useState<Cosmetic[]>([]);
  const [equipped, setEquipped] = useState<Equipped>(DEFAULT_EQUIPPED);
  const [preview, setPreview] = useState<Equipped>(DEFAULT_EQUIPPED);
  const [cat, setCat] = useState<keyof Equipped>("shape");
  const [saving, setSaving] = useState(false);
  const [todayNom, setTodayNom] = useState<NomState | null>(null);
  const [expression, setExpression] = useState<"today" | "happy" | "sad">("today");
  const previewNom = expression === "today" ? (todayNom ?? nomFromLegacy("neutral")) : nomFromLegacy(expression === "happy" ? "celebrating" : "tired");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [locked, setLocked] = useState<Cosmetic | null>(null);

  async function load() {
    setErr(null);
    try { const r = await api.cosmetics(); setItems(r.items); setEquipped(r.equipped); setPreview(r.equipped); } catch (e: any) { setErr(e.message); } finally { setLoading(false); }
    api.summaryToday().then(s => setTodayNom(s.nom ?? nomFromLegacy(s.buddy.state))).catch(() => {});
  }
  useEffect(() => { load(); }, [isPremium]);

  const [sparkle, setSparkle] = useState(0);
  async function select(c: Cosmetic) {
    if (saving) return;
    if (!c.available) {
      // Locked items preview on the stage only (local state) — never persisted, never equipped on the server.
      track("premium_cosmetic_selected", { id: c.id });
      setPreview({ ...equipped, [c.category]: c.id } as Equipped);
      setLocked(c);
      return;
    }
    const next = { ...preview, [c.category]: c.id } as Equipped;
    setPreview(next);
    setSaving(true);
    try {
      const r = await api.equip(c.category, c.id); setEquipped(r.equipped); setPreview(r.equipped); track("cosmetic_equipped", { id: c.id });
      if (c.legendary) { haptic("success"); setSparkle(k => k + 1); } // cosmetic: gold burst for the two 100-day rewards
      await refresh();
    }
    catch (e: any) { setPreview(equipped); toast.show(e.message, { icon: "alert-circle" }); }
    finally { setSaving(false); }
  }
  function closeLocked() { setLocked(null); setPreview(equipped); }

  const list = items.filter(i => i.category === cat).sort((a, b) => a.sort_order - b.sort_order);
  const regular = list.filter(i => i.unlock_type !== "achievement");
  const rewards = list.filter(i => i.unlock_type === "achievement"); // already difficulty-ordered by the server
  const progressText = (c: Cosmetic) => c.achievement?.progress ? `${Math.min(c.achievement.progress.value, c.achievement.progress.threshold)} / ${c.achievement.progress.threshold}` : null;
  const renderTile = (c: Cosmetic) => {
    const on = preview[cat] === c.id;
    const isReward = c.unlock_type === "achievement";
    return (
      <Pressable key={c.id} testID={`cosmetic-${c.id}`} disabled={saving} onPress={() => select(c)} accessibilityRole="radio" accessibilityState={{ checked: on, selected: on, disabled: saving }} accessibilityLabel={`${c.name}${on ? ", selected" : ""}${c.available ? "" : isReward ? `, achievement reward: ${c.achievement?.name ?? ""}` : ", premium"}`}
        style={({ pressed }) => [styles.tile, { width: tileWidth }, on && styles.tileOn, isReward && styles.tileReward, isReward && c.available && styles.tileRewardEarned, c.legendary && styles.tileLegendary, pressed && { opacity: 0.85 }]}>
        {c.legendary && <View style={styles.legendRibbon} testID={`cosmetic-${c.id}-legendary`}><Icon name="ribbon" size={9} color={colors.onSurfaceInverse} /><Text style={styles.legendRibbonText}>LEGENDARY</Text></View>}
        <View style={{ opacity: c.available ? 1 : 0.6 }}>
          <BuddyAvatar nom={previewNom} equipped={{ ...DEFAULT_EQUIPPED, shape: preview.shape, skin: preview.skin, [cat]: c.id }} size={74} animate={false} showBackground={cat === "background"} />
        </View>
        <Text style={styles.tileName} numberOfLines={1}>{c.name}</Text>
        {isReward && <Text style={[styles.earn, c.available && { color: colors.premium }]} numberOfLines={1}>{c.available ? "Earned" : `🏆 ${c.achievement?.name ?? "Achievement"}`}</Text>}
        {isReward && !c.available && progressText(c) && <Text style={styles.progress}>{progressText(c)}</Text>}
        {on && <View testID={`cosmetic-${c.id}-selected`} style={styles.selectedMark}><Icon name="checkmark-circle" size={16} color={colors.brandPrimary} /></View>}
        {!c.available && <View style={[styles.lock, isReward && { backgroundColor: colors.premium }, c.legendary && { top: 20 }]}><Icon name={isReward ? "trophy" : "lock-closed"} size={11} color={colors.onSurfaceInverse} /></View>}
        {c.unlock_type === "premium" && <View style={styles.badge}><Icon name="sparkles" size={9} color={colors.premium} /></View>}
      </Pressable>
    );
  };
  const lockedProgress = locked ? progressText(locked) : null;
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title={`Customize ${user?.nom_name ?? "Nom"}`} onBack={() => router.back()} right={!isPremium ? <Pressable onPress={() => router.push("/paywall")} testID="customize-premium"><PremiumBadge small /></Pressable> : undefined} />
      <View style={styles.stage}>
        <BuddyAvatar nom={previewNom} equipped={preview} size={150} testID="buddy-preview" />
        {sparkle > 0 && <SparkleBurst key={sparkle} />}
        <View style={styles.expressionPicker}>
          <Text style={styles.previewLabel} testID="expression-preview-label">PREVIEW EXPRESSIONS</Text>
          <Segmented value={expression} onChange={setExpression} options={[{ value: "today", label: "Today" }, { value: "happy", label: "Happy" }, { value: "sad", label: "Low energy" }]} />
        </View>
        <Text style={styles.saveStatus} testID="customization-save-status">{saving ? "Saving your look…" : "Your look saves automatically"}</Text>
      </View>
      <ScrollView horizontal style={styles.categoryScroll} testID="customization-categories" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
        {CATS.map(c => (
          <Pressable key={c.key} onPress={() => setCat(c.key)} testID={`cat-${c.key}`} style={[styles.tab, cat === c.key && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: cat === c.key }}>
            <Text style={[styles.tabText, cat === c.key && { color: colors.onBrandPrimary }]}>{c.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {loading ? <LoadingState rows={2} /> : err ? <ErrorState message={err} onRetry={load} /> : (
        <ScrollView testID="cosmetics-grid" contentContainerStyle={styles.gridWrap}>
          <View style={styles.grid}>{regular.map(renderTile)}</View>
          {rewards.length > 0 && (
            <View style={styles.rewardSection} testID="achievement-rewards-section">
              <View style={styles.rewardHeader}>
                <View style={styles.rewardIcon}><Icon name="trophy" size={14} color={colors.onSurfaceInverse} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rewardTitle}>ACHIEVEMENT REWARDS</Text>
                  <Text style={styles.rewardSub}>Earned by playing, not by Premium. Easiest first.</Text>
                </View>
              </View>
              <View style={styles.grid}>{rewards.map(renderTile)}</View>
            </View>
          )}
        </ScrollView>
      )}

      <Sheet visible={!!locked} onClose={closeLocked}>
        <View style={{ alignItems: "center", gap: spacing.sm }}>
          {locked && <BuddyAvatar state="celebrating" equipped={{ ...preview, [locked.category]: locked.id }} size={140} />}
          {locked?.unlock_type === "achievement" ? (
            <>
              <View style={[styles.rewardPill, locked.legendary && { backgroundColor: colors.premium }]}><Icon name={locked.legendary ? "ribbon" : "trophy"} size={12} color={colors.onSurfaceInverse} /><Text style={styles.rewardPillText}>{locked.legendary ? "LEGENDARY · 100-DAY REWARD" : "ACHIEVEMENT REWARD"}</Text></View>
              <Text style={styles.lockTitle} testID="locked-reward-title">{locked.name}</Text>
              <Text style={styles.lockSub} testID="locked-reward-requirement">Unlock by completing “{locked.achievement?.name}” — {locked.achievement?.requirement}.</Text>
              {locked.achievement?.progress && (
                <View style={styles.progressBox} testID="locked-reward-progress-box">
                  <View style={styles.progressHead}>
                    <Text style={styles.lockProgress} testID="locked-reward-progress">{lockedProgress} so far</Text>
                    <Text style={styles.progressPct}>{Math.min(100, Math.round(locked.achievement.progress.pct * 100))}%</Text>
                  </View>
                  <ProgressBar value={Math.min(1, locked.achievement.progress.pct)} color={colors.premium} track={colors.surfaceSecondary} height={10} />
                  <Text style={styles.progressLeft} testID="locked-reward-remaining">
                    {Math.max(0, locked.achievement.progress.threshold - locked.achievement.progress.value) === 0
                      ? "You've met the goal — it unlocks on your next sync."
                      : `${Math.max(0, locked.achievement.progress.threshold - locked.achievement.progress.value)} more to go — ${user?.nom_name ?? "Nom"} is rooting for you.`}
                  </Text>
                </View>
              )}
              <Text style={styles.fine}>Once earned it's yours to wear — no Premium needed, and it never expires.</Text>
              <Button title="View achievements" onPress={() => { closeLocked(); router.push("/achievements"); }} style={{ alignSelf: "stretch" }} />
            </>
          ) : (
            <>
              <View style={{ alignItems: "center", gap: 4 }}><PremiumBadge /><Text style={styles.lockTitle}>{locked?.name} is a Premium look</Text></View>
              <Text style={styles.lockSub}>You're previewing it on {user?.nom_name ?? "Nom"} right now. Premium unlocks every outfit, skin, hat, accessory and background — achievement rewards stay earn‑only.</Text>
              <Button title="Try Premium" onPress={() => { closeLocked(); router.push("/paywall"); }} style={{ alignSelf: "stretch", marginTop: spacing.sm }} testID="locked-try-premium" />
            </>
          )}
          <Button title="Not now" variant="ghost" onPress={closeLocked} />
        </View>
      </Sheet>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  stage: { alignItems: "center", paddingTop: spacing.md, paddingBottom: spacing.md, gap: spacing.sm },
  expressionPicker: { width: "85%", maxWidth: 360, gap: spacing.sm },
  previewLabel: { fontSize: 10, fontWeight: "800", letterSpacing: 1.2, color: colors.textSecondary, textAlign: "center" },
  saveStatus: { color: colors.textSecondary, fontSize: fontSize.xs },
  categoryScroll: { flexGrow: 0, flexShrink: 0 },
  selectedMark: { position: "absolute", bottom: 5, right: 5 },
  tabs: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.md },
  tab: { paddingHorizontal: spacing.lg, height: 44, borderRadius: radius.pill, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, justifyContent: "center" },
  tabOn: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  tabText: { fontWeight: "700", color: colors.onSurface, fontSize: fontSize.sm },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, paddingHorizontal: spacing.lg },
  gridWrap: { paddingBottom: spacing.xxxl, gap: spacing.lg },
  tile: { aspectRatio: 0.85, backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.border, alignItems: "center", justifyContent: "center", gap: 2, padding: spacing.xs },
  tileOn: { borderColor: colors.brandPrimary, backgroundColor: colors.surfaceTertiary },
  tileReward: { borderColor: colors.premium + "55", backgroundColor: colors.premium + "0E" },
  tileRewardEarned: { borderColor: colors.premium },
  tileLegendary: { borderColor: colors.premium, borderWidth: 2, backgroundColor: colors.premium + "16", paddingTop: 18 },
  legendRibbon: { position: "absolute", top: 0, left: 0, right: 0, height: 16, backgroundColor: colors.premium, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
  legendRibbonText: { fontSize: 8, fontWeight: "900", letterSpacing: 1, color: colors.onSurfaceInverse },
  tileName: { fontSize: fontSize.xs, fontWeight: "700", color: colors.onSurface, textAlign: "center", paddingHorizontal: 4 },
  lock: { position: "absolute", top: 6, right: 6, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.surfaceInverse, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: 6, left: 6, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.premium + "22", alignItems: "center", justifyContent: "center" },
  earn: { fontSize: 9, fontWeight: "800", color: colors.textSecondary, paddingHorizontal: 4 },
  progress: { fontSize: 9, fontWeight: "700", color: colors.muted },
  rewardSection: { gap: spacing.md },
  rewardHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginHorizontal: spacing.lg, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  rewardIcon: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.premium, alignItems: "center", justifyContent: "center" },
  rewardTitle: { fontSize: 11, fontWeight: "800", letterSpacing: 1, color: colors.onSurface },
  rewardSub: { fontSize: fontSize.xs, color: colors.textSecondary, marginTop: 1 },
  rewardPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: spacing.md, height: 26, borderRadius: radius.pill, backgroundColor: colors.premium },
  rewardPillText: { fontSize: 10, fontWeight: "800", letterSpacing: 1, color: colors.onSurfaceInverse },
  lockProgress: { fontSize: fontSize.md, fontWeight: "800", color: colors.premium },
  progressBox: { alignSelf: "stretch", gap: spacing.sm, backgroundColor: colors.surfaceTertiary, borderRadius: radius.lg, padding: spacing.md },
  progressHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  progressPct: { fontSize: fontSize.sm, fontWeight: "800", color: colors.textSecondary, fontVariant: ["tabular-nums"] },
  progressLeft: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 17 },
  fine: { fontSize: fontSize.xs, color: colors.muted, textAlign: "center", lineHeight: 18 },
  lockTitle: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  lockSub: { fontSize: fontSize.sm, color: colors.textSecondary, textAlign: "center", lineHeight: 20 },
});

/** Gold sparkle burst over the stage when a Legendary (100-day) reward is equipped. Decorative, self-dismissing. */
function SparkleBurst() {
  const { colors } = useTheme();
  const [show, setShow] = useState(true);
  useEffect(() => { const t = setTimeout(() => setShow(false), 1500); return () => clearTimeout(t); }, []);
  if (!show) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} testID="legendary-sparkle">
      {Array.from({ length: 10 }).map((_, i) => {
        const a = (i / 10) * Math.PI * 2;
        return (
          <Animated.View key={i} entering={ZoomIn.delay(i * 45).duration(260)} exiting={FadeOut.duration(300)}
            style={{ position: "absolute", left: "50%", top: 80, marginLeft: Math.cos(a) * 92 - 8, marginTop: Math.sin(a) * 70 - 8 }}>
            <Icon name="sparkles" size={i % 3 === 0 ? 20 : 14} color={i % 2 ? colors.premium : colors.brandSecondary} />
          </Animated.View>
        );
      })}
    </View>
  );
}
