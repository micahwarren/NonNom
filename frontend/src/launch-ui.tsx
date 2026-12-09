// Launch / auth / onboarding cosmetics: Nom-led stage, speech bubbles, soft drifting backdrop, tactile inputs and option
// cards. Purely presentational — screens keep their own state, handlers and testIDs.
import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from "react-native";
import Animated, { Easing, FadeIn, cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import type { BuddyState, Equipped } from "./api";
import { BuddyAvatar } from "./buddy";
import type { NomAccessory, NomAnimation, NomExpression, NomState } from "./nom-state";
import { nomFromLegacy } from "./nom-state";
import { Icon, IconName } from "./ui";
import { ThemeColors, fontSize, radius, shadow, spacing, useTheme, useThemeStyles } from "./theme";

/** A static Nom mood for screens that have no server state yet (auth, onboarding). */
export function nomMood(facialExpression: NomExpression, animation: NomAnimation = "idle", accessories: NomAccessory[] = []): NomState {
  return { ...nomFromLegacy("neutral"), facialExpression, animation, accessories };
}

export function haptic(kind: "select" | "light" | "medium" | "heavy" | "success") {
  if (Platform.OS === "web") return;
  const run = kind === "select" ? Haptics.selectionAsync()
    : kind === "success" ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    : Haptics.impactAsync(kind === "light" ? Haptics.ImpactFeedbackStyle.Light : kind === "heavy" ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Medium);
  run.catch(() => {});
}

export function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled?.().then(setReduce).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", setReduce);
    return () => sub?.remove?.();
  }, []);
  return reduce;
}

/** Three soft, slowly drifting colour fields behind a screen. Never intercepts touches. */
export function SoftBackdrop() {
  const { colors, scheme } = useTheme();
  const dim = scheme === "dark" ? 0.45 : 1;
  const drift = useSharedValue(0);
  useEffect(() => { drift.value = withRepeat(withTiming(1, { duration: 7000, easing: Easing.inOut(Easing.sin) }), -1, true); }, [drift]);
  const a = useAnimatedStyle(() => ({ transform: [{ translateY: drift.value * 14 }, { translateX: drift.value * -8 }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ translateY: drift.value * -18 }, { translateX: drift.value * 6 }] }));
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      <Animated.View style={[a, bd.blob, { top: -90, right: -70, width: 270, height: 240, borderRadius: 130, backgroundColor: colors.brandTertiary, opacity: 0.38 * dim }]} />
      <Animated.View style={[b, bd.blob, { top: 200, left: -120, width: 230, height: 210, borderRadius: 115, backgroundColor: colors.brandSecondary, opacity: (scheme === "dark" ? 0.12 : 0.22) * dim }]} />
      <View style={[bd.blob, { bottom: -130, right: -50, width: 320, height: 290, borderRadius: 160, backgroundColor: colors.brandPrimary, opacity: 0.08 * dim }]} />
    </View>
  );
}
const bd = StyleSheet.create({ blob: { position: "absolute" } });

/** Nom's line. Fades/slides in place when the text changes — deliberately NOT a keyed remount with a layout animation:
 *  on iOS (Fabric) a mounting entering-animation next to a focused TextInput dismisses the keyboard. */
export function SpeechBubble({ text, tail = "top", style, testID }: { text: string; tail?: "top" | "left"; style?: object; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const reduce = useReduceMotion();
  const op = useSharedValue(1);
  const ty = useSharedValue(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (reduce) return;
    op.value = 0; ty.value = -6;
    op.value = withTiming(1, { duration: 240, easing: Easing.out(Easing.cubic) });
    ty.value = withTiming(0, { duration: 240, easing: Easing.out(Easing.cubic) });
  }, [text, reduce, op, ty]);
  const anim = useAnimatedStyle(() => ({ opacity: op.value, transform: [{ translateY: ty.value }] }));
  return (
    <Animated.View style={[anim, s.bubbleWrap, tail === "left" && { flexDirection: "row", alignItems: "center" }, style]} testID={testID} accessibilityLiveRegion="polite">
      {tail === "top" ? <View style={[s.tail, { borderBottomColor: colors.surfaceSecondary }]} /> : <View style={[s.tailLeft, { borderRightColor: colors.surfaceSecondary }]} />}
      <View style={[s.bubble, tail === "left" && { flex: 1 }]}><Text style={[s.bubbleText, tail === "left" && { textAlign: "left" }]}>{text}</Text></View>
    </Animated.View>
  );
}

/** Nom on a soft glow disc with an optional spoken line underneath. The hero of welcome, login and signup. */
export function NomStage({ state, nom, size = 150, line, equipped, testID }: { state?: BuddyState; nom?: NomState | null; size?: number; line?: string; equipped?: Partial<Equipped>; testID?: string }) {
  const { colors } = useTheme();
  const reduce = useReduceMotion();
  const ring = size * 1.34;
  return (
    <View style={{ alignItems: "center", gap: spacing.sm }}>
      <View style={{ width: ring, height: ring, alignItems: "center", justifyContent: "center" }}>
        <View style={{ position: "absolute", width: ring, height: ring, borderRadius: ring / 2, backgroundColor: colors.surfaceTertiary, opacity: 0.55 }} />
        <View style={{ position: "absolute", width: size * 1.12, height: size * 1.12, borderRadius: size * 0.56, backgroundColor: colors.surfaceSecondary, opacity: 0.7 }} />
        <BuddyAvatar state={state} nom={nom} size={size} equipped={equipped} animate={!reduce} testID={testID} />
      </View>
      {line ? <SpeechBubble text={line} style={{ maxWidth: 320 }} /> : null}
    </View>
  );
}

/** Compact conversation row for dense steps: small Nom at the left, line at the right. */
export function NomRow({ state, nom, line, equipped, testID }: { state?: BuddyState; nom?: NomState | null; line: string; equipped?: Partial<Equipped>; testID?: string }) {
  const { colors } = useTheme();
  const reduce = useReduceMotion();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
      <View style={{ width: 92, height: 92, alignItems: "center", justifyContent: "center" }}>
        <View style={{ position: "absolute", width: 92, height: 92, borderRadius: 46, backgroundColor: colors.surfaceTertiary, opacity: 0.55 }} />
        <BuddyAvatar state={state} nom={nom} size={72} equipped={equipped} animate={!reduce} testID={testID} />
      </View>
      <SpeechBubble text={line} tail="left" style={{ flex: 1 }} />
    </View>
  );
}

/** Branded first paint while auth hydrates and Home's data warms up: the cream backdrop with four softly pulsing dots.
 *  Reduced motion → static dots. Loops are cancelled on unmount. */
export function LaunchMoment() {
  const { colors } = useTheme();
  const reduce = useReduceMotion();
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" }} testID="launch-moment">
      <SoftBackdrop />
      <View style={{ flexDirection: "row", gap: 14 }} testID="launch-dots" accessibilityRole="progressbar" accessibilityLabel="Loading">
        {[0, 1, 2, 3].map(i => <LoadingDot key={i} delay={i * 160} animate={!reduce} color={colors.brandPrimary} />)}
      </View>
    </View>
  );
}

function LoadingDot({ delay, animate, color }: { delay: number; animate: boolean; color: string }) {
  const v = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(v);
    if (!animate) { v.value = 1; return; }
    v.value = 0;
    v.value = withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 420, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 420, easing: Easing.inOut(Easing.sin) })), -1, false));
    return () => cancelAnimation(v);
  }, [animate, delay, v]);
  const anim = useAnimatedStyle(() => ({ opacity: 0.35 + v.value * 0.65, transform: [{ scale: 0.8 + v.value * 0.3 }] }));
  return <Animated.View style={[anim, { width: 14, height: 14, borderRadius: 7, backgroundColor: color }]} />;
}

/** Text input with a leading icon, coral focus ring and an eye toggle for passwords. Forwards every TextInput prop. */
export function AuthField({ icon, label, secure, onFocus, onBlur, style, ...rest }: TextInputProps & { icon: IconName; label: React.ReactNode; secure?: boolean }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const [focused, setFocused] = useState(false);
  const [show, setShow] = useState(false);
  return (
    // collapsable={false}: on the New Architecture a flattened/re-created wrapper around a TextInput blurs it
    // (keyboard pops up and closes at once) when the focus style toggles — see facebook/react-native#45798.
    <View style={{ gap: 6 }} collapsable={false}>
      <Text style={s.fieldLabel}>{label}</Text>
      <View style={[s.inputWrap, focused && s.inputWrapFocused]} collapsable={false}>
        <Icon name={icon} size={18} color={focused ? colors.brandPrimary : colors.muted} />
        <TextInput
          placeholderTextColor={colors.muted} {...rest} secureTextEntry={secure && !show} style={[s.input, style]}
          onFocus={e => { setFocused(true); onFocus?.(e); }} onBlur={e => { setFocused(false); onBlur?.(e); }}
        />
        {secure && (
          <Pressable onPress={() => setShow(v => !v)} hitSlop={8} style={s.eye} accessibilityRole="button" accessibilityLabel={show ? "Hide password" : "Show password"}>
            <Icon name={show ? "eye-off-outline" : "eye-outline"} size={18} color={colors.muted} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** Tactile radio card: springs down on press, lifts + coral border when selected, selection haptic. */
export function OptionCard({ icon, title, sub, selected, onPress, testID }: { icon?: IconName; title: string; sub?: string; selected: boolean; onPress: () => void; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={anim}>
      <Pressable
        testID={testID} accessibilityRole="radio" accessibilityState={{ selected }}
        onPressIn={() => { scale.value = withSpring(0.975, { damping: 18, stiffness: 320 }); }}
        onPressOut={() => { scale.value = withSpring(1, { damping: 14, stiffness: 260 }); }}
        onPress={() => { haptic("select"); onPress(); }}
        style={[s.option, selected && s.optionOn]}
      >
        {icon && <View style={[s.optIcon, selected && { backgroundColor: colors.brandPrimary }]}><Icon name={icon} size={22} color={selected ? colors.onBrandPrimary : colors.brandPrimary} /></View>}
        <View style={{ flex: 1 }}>
          <Text style={s.optTitle}>{title}</Text>
          {sub ? <Text style={s.optSub}>{sub}</Text> : null}
        </View>
        <View style={[s.radio, selected && s.radioOn]}>{selected && <Animated.View entering={FadeIn.duration(140)}><Icon name="checkmark" size={14} color={colors.onBrandPrimary} /></Animated.View>}</View>
      </Pressable>
    </Animated.View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  bubbleWrap: { alignItems: "center" },
  bubble: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, ...shadow.card },
  bubbleText: { fontSize: fontSize.md, fontWeight: "700", color: colors.onSurface, lineHeight: 22, textAlign: "center" },
  tail: { width: 0, height: 0, borderLeftWidth: 9, borderRightWidth: 9, borderBottomWidth: 10, borderLeftColor: "transparent", borderRightColor: "transparent", marginBottom: -1 },
  tailLeft: { width: 0, height: 0, borderTopWidth: 8, borderBottomWidth: 8, borderRightWidth: 10, borderTopColor: "transparent", borderBottomColor: "transparent", marginRight: -1 },
  fieldLabel: { fontSize: fontSize.sm, fontWeight: "700", color: colors.onSurfaceSecondary },
  inputWrap: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, paddingHorizontal: spacing.md, minHeight: 54 },
  inputWrapFocused: { borderColor: colors.brandPrimary, ...shadow.brand, shadowOpacity: 0.16 },
  input: { flex: 1, fontSize: fontSize.lg, color: colors.onSurface, paddingVertical: spacing.md },
  eye: { width: 36, height: 44, alignItems: "center", justifyContent: "center", marginRight: -spacing.sm },
  option: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 2, borderColor: colors.border, minHeight: 72 },
  optionOn: { borderColor: colors.brandPrimary, backgroundColor: colors.surfaceTertiary, ...shadow.card },
  optIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  optTitle: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  optSub: { fontSize: fontSize.sm, color: colors.textSecondary, marginTop: 2 },
  radio: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  radioOn: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
});
