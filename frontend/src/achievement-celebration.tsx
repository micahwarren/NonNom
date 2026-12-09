// Achievement celebration: confetti + celebrating Nom + badge details. Fed only by write responses that carry newly-unlocked
// badges (see api.ts), so it never replays on refresh/reopen. Multiple unlocks queue into one modal with "Next".
import React, { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Animated, { Easing, FadeIn, FadeInUp, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
import { useSegments } from "expo-router";
import { useAuth } from "./auth-context";
import { BuddyAvatar } from "./buddy";
import { nomFromLegacy } from "./nom-state";
import { subscribeAchievements, celebrationDelay, UnlockedAchievement } from "./achievement-events";
import { Button, Icon, IconName } from "./ui";
import { ThemeColors, useThemeStyles, fontSize, radius, spacing } from "./theme";

const CONFETTI = 26;

export function AchievementCelebration() {
  const { colors, styles } = useThemeStyles(createStyles);
  const { user } = useAuth();
  const segments = useSegments();
  // null while a native modal screen (Log Exercise, Describe, Scan…) is open: unlocks earned there are held and shown
  // once the user closes it — never presented on top of it (see celebrationDelay).
  const delay = celebrationDelay(segments[0]);
  const [pending, setPending] = useState<UnlockedAchievement[]>([]);
  const [queue, setQueue] = useState<UnlockedAchievement[]>([]);
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled?.().then(setReduceMotion).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", setReduceMotion);
    return () => sub?.remove?.();
  }, []);
  useEffect(() => subscribeAchievements(items => setPending(p => [...p, ...items])), []);
  useEffect(() => {
    if (!pending.length || delay === null) return;
    const timer = setTimeout(() => {
      setQueue(q => { const seen = new Set(q.map(i => i.id)); return [...q, ...pending.filter(i => !seen.has(i.id))]; });
      setPending([]);
    }, delay);
    return () => clearTimeout(timer);
  }, [pending, delay]);
  const current = queue[0];
  const dismiss = () => setQueue(q => q.slice(1));
  const remaining = queue.length - 1;
  if (!current || !user || delay === null) return null;
  const celebrateNom = nomFromLegacy("celebrating");
  return (
    <Modal visible transparent animationType={reduceMotion ? "none" : "fade"} onRequestClose={dismiss} statusBarTranslucent>
      <View style={styles.backdrop} testID="achievement-celebration">
        {!reduceMotion && <Confetti colors={[colors.brandPrimary, colors.brandSecondary, colors.premium, colors.protein, colors.carbs, colors.success]} />}
        <Animated.View entering={reduceMotion ? undefined : FadeInUp.duration(320)} style={styles.card}>
          <Text style={styles.kicker}>Achievement unlocked</Text>
          <BuddyAvatar nom={celebrateNom} equipped={user.buddy?.equipped} size={150} animate={!reduceMotion} reactionKey={current.id} testID="celebration-nom" />
          <View style={styles.badge}><Icon name={current.icon as IconName} size={30} color={colors.onBrandSecondary} /></View>
          <Text style={styles.name} testID="celebration-name">{current.name}</Text>
          <Text style={styles.desc}>{current.description}</Text>
          {current.reward_name && (
            <Animated.View entering={reduceMotion ? undefined : FadeIn.delay(250)} style={styles.reward} testID="celebration-reward">
              <Icon name="gift" size={16} color={colors.premium} />
              <Text style={styles.rewardText}>New for {user.nom_name ?? "Nom"}: {current.reward_name}</Text>
            </Animated.View>
          )}
          <Button title={remaining > 0 ? `Next (${remaining} more)` : "Nice!"} onPress={dismiss} size="lg" style={{ alignSelf: "stretch", marginTop: spacing.sm }} testID="celebration-dismiss" />
          {remaining > 0 && <Pressable onPress={() => setQueue([])} style={styles.skip} accessibilityRole="button" testID="celebration-skip"><Text style={styles.skipText}>Skip all</Text></Pressable>}
        </Animated.View>
      </View>
    </Modal>
  );
}

function Confetti({ colors }: { colors: string[] }) {
  const { width, height } = useWindowDimensions();
  const pieces = useMemo(() => Array.from({ length: CONFETTI }, (_, i) => ({ x: Math.random() * width, delay: Math.random() * 500, size: 6 + Math.random() * 8, color: colors[i % colors.length], drift: (Math.random() - 0.5) * 120, spin: Math.random() > 0.5 ? 1 : -1 })), [width, colors]);
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>{pieces.map((p, i) => <Piece key={i} {...p} height={height} />)}</View>;
}

function Piece({ x, delay, size, color, drift, spin, height }: { x: number; delay: number; size: number; color: string; drift: number; spin: number; height: number }) {
  const t = useSharedValue(0);
  useEffect(() => { t.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2600 + delay, easing: Easing.in(Easing.quad) }), -1, false)); }, []);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x + drift * t.value }, { translateY: -40 + (height + 60) * t.value }, { rotate: `${spin * 720 * t.value}deg` }],
    opacity: t.value < 0.9 ? 1 : (1 - t.value) * 10,
  }));
  return <Animated.View style={[{ position: "absolute", width: size, height: size * 0.6, borderRadius: 2, backgroundColor: color }, style]} />;
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.overlay, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  card: { width: "100%", maxWidth: 380, backgroundColor: colors.surfaceSecondary, borderRadius: radius.xl, padding: spacing.xl, alignItems: "center", gap: spacing.sm },
  kicker: { fontSize: fontSize.xs, fontWeight: "800", color: colors.brandPrimary, textTransform: "uppercase", letterSpacing: 1 },
  badge: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.brandSecondary, alignItems: "center", justifyContent: "center", marginTop: -spacing.md },
  name: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  desc: { fontSize: fontSize.sm, color: colors.textSecondary, textAlign: "center", lineHeight: 20 },
  reward: { flexDirection: "row", alignItems: "center", gap: spacing.xs, backgroundColor: colors.surfaceTertiary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  rewardText: { fontSize: fontSize.xs, fontWeight: "700", color: colors.onSurface },
  skip: { minHeight: 44, justifyContent: "center" },
  skipText: { color: colors.textSecondary, fontWeight: "700", fontSize: fontSize.sm },
});
