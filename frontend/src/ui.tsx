// NomNom design system — reusable primitives. Every screen composes from these.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle, Platform, KeyboardAvoidingView, useWindowDimensions,
} from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@react-native-vector-icons/ionicons";
import { useThemeStyles, useTheme, ThemeColors, fontSize, radius, shadow, spacing, touch } from "./theme";

export type IconName = React.ComponentProps<typeof Ionicons>["name"];

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) {
  const { colors } = useTheme();
  color ??= colors.onSurface;
  return <Ionicons name={name} size={size} color={color} />;
}

// --- Button ------------------------------------------------------------------
type ButtonProps = {
  title: string; onPress?: () => void; variant?: "primary" | "secondary" | "ghost" | "danger" | "dark";
  size?: "md" | "lg" | "sm"; icon?: IconName; loading?: boolean; disabled?: boolean; style?: ViewStyle; testID?: string; accessibilityLabel?: string;
};
export function Button({ title, onPress, variant = "primary", size = "md", icon, loading, disabled, style, testID, accessibilityLabel }: ButtonProps) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const bg = { primary: colors.brandPrimary, secondary: colors.surfaceSecondary, ghost: "transparent", danger: colors.error, dark: colors.surfaceInverse }[variant];
  const fg = { primary: colors.onBrandPrimary, secondary: colors.brandPrimary, ghost: colors.brandPrimary, danger: colors.onError, dark: colors.onSurfaceInverse }[variant];
  const h = size === "lg" ? touch.button + 4 : size === "sm" ? 38 : touch.button - 4;
  return (
    <Pressable
      testID={testID} onPress={onPress} disabled={disabled || loading} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title}
      style={({ pressed }) => [
        s.btn, { backgroundColor: bg, height: h, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
        variant === "secondary" && { borderWidth: 1.5, borderColor: colors.brandPrimary },
        variant === "primary" && !disabled && shadow.brand, style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : (
        <View style={s.btnInner}>
          {icon && <Icon name={icon} size={size === "sm" ? 16 : 19} color={fg} />}
          <Text style={[s.btnText, { color: fg, fontSize: size === "sm" ? fontSize.sm : size === "lg" ? fontSize.lg : fontSize.md }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function IconButton({ name, onPress, size = 44, color, bg, testID, label }: { name: IconName; onPress?: () => void; size?: number; color?: string; bg?: string; testID?: string; label?: string }) {
  const { colors } = useTheme();
  color ??= colors.onSurface;
  bg ??= colors.surfaceSecondary;
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityLabel={label ?? name} hitSlop={6}
      style={({ pressed }) => [{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 }]}>
      <Icon name={name} size={size * 0.5} color={color} />
    </Pressable>
  );
}

// --- Card / layout --------------------------------------------------------------
export function Card({ children, style, onPress, testID }: { children: React.ReactNode; style?: ViewStyle | ViewStyle[]; onPress?: () => void; testID?: string }) {
  const { styles: s } = useThemeStyles(createStyles);
  if (onPress) {
    return <Pressable testID={testID} onPress={onPress} style={({ pressed }) => [s.card, style, pressed && { opacity: 0.85 }]}>{children}</Pressable>;
  }
  return <View testID={testID} style={[s.card, style]}>{children}</View>;
}

export function SectionTitle({ title, action, onAction, testID }: { title: string; action?: string; onAction?: () => void; testID?: string }) {
  const { styles: s } = useThemeStyles(createStyles);
  return (
    <View style={s.sectionRow}>
      <Text style={s.sectionTitle}>{title}</Text>
      {action && <Pressable testID={testID ?? `section-${title.toLowerCase().replace(/\s+/g, "-")}-action`} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }} onPress={onAction} hitSlop={4}><Text style={s.sectionAction}>{action}</Text></Pressable>}
    </View>
  );
}

export function ScreenHeader({ title, onBack, close, right, subtitle }: { title: string; onBack?: () => void; close?: boolean; right?: React.ReactNode; subtitle?: string }) {
  const { styles: s } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  return (
    // Sides size to their content (a "Premium" badge is wider than an icon button); the title is centered on the screen
    // independently and padded so it can never sit under either side.
    <View style={[s.header, { paddingTop: insets.top + spacing.sm }]}>
      <View style={s.headerSide}>{onBack && <IconButton name={close ? "close" : "chevron-back"} onPress={onBack} label={close ? "Close" : "Back"} testID="header-back" />}</View>
      <View pointerEvents="none" style={[s.headerCenter, { top: insets.top + spacing.sm }]}>
        <Text style={s.headerTitle} numberOfLines={1}>{title}</Text>
        {subtitle && <Text style={s.headerSub}>{subtitle}</Text>}
      </View>
      <View style={{ flex: 1 }} />
      <View style={[s.headerSide, { alignItems: "flex-end" }]}>{right}</View>
    </View>
  );
}

// --- Progress -----------------------------------------------------------------
export function ProgressBar({ value, color, height = 10, track }: { value: number; color?: string; height?: number; track?: string }) {
  const { colors } = useTheme();
  color ??= colors.brandPrimary;
  track ??= colors.surfaceTertiary;
  const w = useSharedValue(0);
  const pct = Math.max(0, Math.min(1, isFinite(value) ? value : 0));
  useEffect(() => { w.value = withTiming(pct, { duration: 600, easing: Easing.out(Easing.cubic) }); }, [pct]);
  const st = useAnimatedStyle(() => ({ width: `${w.value * 100}%` }));
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: track, overflow: "hidden" }} accessibilityRole="progressbar" accessibilityValue={{ now: Math.round(pct * 100), min: 0, max: 100 }}>
      <Animated.View style={[{ height: "100%", borderRadius: height / 2, backgroundColor: color }, st]} />
    </View>
  );
}

export function MacroCard({ label, value, target, color, unit = "g", testID }: { label: string; value: number; target: number; color: string; unit?: string; testID?: string }) {
  const { styles: s } = useThemeStyles(createStyles);
  const left = Math.max(0, target - value);
  return (
    <Card style={s.macroCard} testID={testID}>
      <View style={s.macroTop}>
        <View style={[s.dot, { backgroundColor: color }]} />
        <Text style={s.macroLabel}>{label}</Text>
      </View>
      <Text style={s.macroValue}>{Math.round(value)}<Text style={s.macroTarget}> / {target}{unit}</Text></Text>
      <ProgressBar value={value / Math.max(target, 1)} color={color} height={6} />
      <Text style={s.macroLeft}>{left > 0 ? `${Math.round(left)}${unit} left` : "Target reached"}</Text>
    </Card>
  );
}

export function StatCard({ label, value, sub, icon, color, testID, style, onPress }: { label: string; value: string; sub?: string; icon?: IconName; color?: string; testID?: string; style?: ViewStyle; onPress?: () => void }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  color ??= colors.brandPrimary;
  return (
    <Card style={[s.statCard, style ?? {}]} testID={testID} onPress={onPress}>
      <View style={s.statTop}>
        {icon && <View style={[s.statIcon, { backgroundColor: color + "22" }]}><Icon name={icon} size={16} color={color} /></View>}
        <Text style={s.statLabel} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={s.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{value}</Text>
      <Text style={s.statSub} numberOfLines={1}>{sub ?? " "}</Text>
    </Card>
  );
}

// --- States -----------------------------------------------------------------
export function EmptyState({ icon = "leaf-outline", title, message, ctaTitle, onCta, ctaTestID, compact }: { icon?: IconName; title: string; message?: string; ctaTitle?: string; onCta?: () => void; ctaTestID?: string; compact?: boolean }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <View style={[s.state, compact && { paddingVertical: spacing.lg }]}>
      <View style={s.stateIcon}><Icon name={icon} size={28} color={colors.brandPrimary} /></View>
      <Text style={s.stateTitle}>{title}</Text>
      {message && <Text style={s.stateMsg}>{message}</Text>}
      {ctaTitle && onCta && <Button title={ctaTitle} onPress={onCta} testID={ctaTestID} size="sm" style={{ minHeight: touch.min, marginTop: spacing.sm, paddingHorizontal: spacing.lg }} />}
    </View>
  );
}

export function ErrorState({ message, onRetry, secondaryTitle, onSecondary, title = "Something went wrong", retryTitle = "Try again" }: { message: string; onRetry?: () => void; secondaryTitle?: string; onSecondary?: () => void; title?: string; retryTitle?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <View style={s.state} testID="error-state">
      <View style={[s.stateIcon, { backgroundColor: colors.error + "1A" }]}><Icon name="alert-circle-outline" size={28} color={colors.error} /></View>
      <Text style={s.stateTitle}>{title}</Text>
      <Text style={s.stateMsg}>{message}</Text>
      <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
        {onRetry && <Button title={retryTitle} onPress={onRetry} size="sm" style={{ paddingHorizontal: spacing.lg }} />}
        {secondaryTitle && onSecondary && <Button title={secondaryTitle} onPress={onSecondary} size="sm" variant="secondary" style={{ paddingHorizontal: spacing.lg }} />}
      </View>
    </View>
  );
}

export function Skeleton({ height = 16, width = "100%", radius: r = radius.sm, style }: { height?: number; width?: number | `${number}%`; radius?: number; style?: ViewStyle }) {
  const { colors } = useTheme();
  const o = useSharedValue(0.5);
  useEffect(() => {
    // withTiming callbacks execute on the native UI thread. Calling a regular
    // JS function from one crashes there, even though it works in web preview.
    o.value = withRepeat(withTiming(1, { duration: 700 }), -1, true);
    return () => cancelAnimation(o);
  }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ height, width, borderRadius: r, backgroundColor: colors.skeleton }, st, style]} />;
}

export function LoadingState({ message, rows = 3 }: { message?: string; rows?: number }) {
  const { styles: s } = useThemeStyles(createStyles);
  return (
    <View style={{ gap: spacing.md, padding: spacing.lg }} testID="loading-state">
      {message && <Text style={s.stateMsg}>{message}</Text>}
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} height={72} radius={radius.lg} />)}
    </View>
  );
}

export function PremiumBadge({ small }: { small?: boolean }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <View style={[s.premium, small && { paddingHorizontal: 8, paddingVertical: 4 }]} testID="premium-badge">
      <Icon name="sparkles" size={small ? 10 : 12} color={colors.onSurfaceInverse} />
      <Text style={[s.premiumText, small && { fontSize: 10 }]} numberOfLines={1}>Premium</Text>
    </View>
  );
}

export function Chip({ label, selected, onPress, icon, testID }: { label: string; selected?: boolean; onPress?: () => void; icon?: IconName; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      style={({ pressed }) => [s.chip, selected && s.chipOn, pressed && { opacity: 0.8 }]}>
      {icon && <Icon name={icon} size={14} color={selected ? colors.onBrandPrimary : colors.onSurface} />}
      <Text style={[s.chipText, selected && { color: colors.onBrandPrimary }]}>{label}</Text>
    </Pressable>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <View style={s.seg}>
      {options.map(o => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} testID={`seg-${o.value}`} style={[s.segItem, value === o.value && s.segOn]} accessibilityRole="button" accessibilityState={{ selected: value === o.value }}>
          <Text style={[s.segText, value === o.value && { color: colors.onSurface }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export const MEALS: { value: "breakfast" | "lunch" | "dinner" | "snacks"; label: string; icon: IconName }[] = [
  { value: "breakfast", label: "Breakfast", icon: "sunny-outline" }, { value: "lunch", label: "Lunch", icon: "partly-sunny-outline" },
  { value: "dinner", label: "Dinner", icon: "moon-outline" }, { value: "snacks", label: "Snacks", icon: "cafe-outline" },
];
export function MealPicker({ value, onChange }: { value: string; onChange: (m: "breakfast" | "lunch" | "dinner" | "snacks") => void }) {
  return (
    <View style={{ flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" }}>
      {MEALS.map(m => <Chip key={m.value} label={m.label} selected={value === m.value} onPress={() => onChange(m.value)} testID={`meal-${m.value}`} />)}
    </View>
  );
}

// --- Form ---------------------------------------------------------------------
export function Field({ label, hint, style, ...rest }: TextInputProps & { label?: string; hint?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    // collapsable={false}: never let the New Architecture flatten/re-create the wrapper around a focused TextInput
    // (that blurs it and the keyboard closes at once) — facebook/react-native#45798.
    <View style={{ gap: 6 }} collapsable={false}>
      {label && <Text style={s.fieldLabel}>{label}</Text>}
      <TextInput placeholderTextColor={colors.muted} {...rest} style={[s.input, style]} />
      {hint && <Text style={s.fieldHint}>{hint}</Text>}
    </View>
  );
}

export function Row({ icon, title, subtitle, onPress, right, danger, testID, iconColor }: { icon?: IconName; title: string; subtitle?: string; onPress?: () => void; right?: React.ReactNode; danger?: boolean; testID?: string; iconColor?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const content = (
    <>
      {icon && <View style={[s.rowIcon, danger && { backgroundColor: colors.error + "1A" }]}><Icon name={icon} size={18} color={danger ? colors.error : iconColor ?? colors.brandPrimary} /></View>}
      <View style={{ flex: 1 }}>
        <Text style={[s.rowTitle, danger && { color: colors.error }]}>{title}</Text>
        {subtitle && <Text testID={testID ? `${testID}-subtitle` : undefined} style={s.rowSub}>{subtitle}</Text>}
      </View>
      {right ?? (onPress ? <Icon name="chevron-forward" size={18} color={colors.muted} /> : null)}
    </>
  );
  // Non-action rows may contain active Switch controls: never put them under
  // a disabled Pressable, which disables descendants in accessibility tools.
  if (!onPress) return <View testID={testID} style={s.row}>{content}</View>;
  return <Pressable testID={testID} onPress={onPress} accessibilityRole="button" style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.surface }]}>{content}</Pressable>;
}

// --- Sheet (bottom sheet built on Modal for cross-platform reliability) -------
export function Sheet({ visible, onClose, title, children, footer, scroll = true, testID = "bottom-sheet" }: { visible: boolean; onClose: () => void; title?: string; children: React.ReactNode; footer?: React.ReactNode; scroll?: boolean; testID?: string }) {
  const { styles: s } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [headerHeight, setHeaderHeight] = useState(100);
  const [footerHeight, setFooterHeight] = useState(64);
  const sheetHeight = height - insets.top - spacing.md;
  const bodyHeight = Math.max(0, Math.min(560, sheetHeight - insets.bottom - spacing.lg - spacing.sm - headerHeight - (footer ? footerHeight : 0)));
  const y = useSharedValue(400);
  useEffect(() => { if (visible) y.value = withTiming(0, { duration: 260, easing: Easing.out(Easing.cubic) }); else y.value = 400; }, [visible, y]);
  const st = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const Body = scroll ? ScrollView : View;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <Pressable testID={`${testID}-backdrop`} style={s.backdrop} onPress={onClose} accessibilityLabel="Close sheet" />
        <Animated.View testID={testID} accessibilityViewIsModal style={[s.sheet, { maxHeight: sheetHeight, paddingBottom: insets.bottom + spacing.lg }, st]}>
          <View onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}>
            <View style={s.grabber} />
            {title && <Text style={s.sheetTitle}>{title}</Text>}
          </View>
          <Body testID={`${testID}-body`} style={[s.sheetBody, { maxHeight: bodyHeight }]} contentContainerStyle={scroll ? { gap: spacing.sm, paddingBottom: spacing.sm } : undefined} keyboardShouldPersistTaps="handled">{children}</Body>
          {footer && <View testID={`${testID}-footer`} onLayout={event => setFooterHeight(event.nativeEvent.layout.height)} style={s.sheetFooter}>{footer}</View>}
        </Animated.View>
        <SheetToast visible={visible} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

// --- Toast -------------------------------------------------------------------
type ToastState = { msg: string; icon?: IconName; actionTitle?: string; onAction?: () => void };
type ToastCtx = { show: (msg: string, opts?: { icon?: IconName; actionTitle?: string; onAction?: () => void }) => void };
const ToastContext = createContext<ToastCtx>({ show: () => {} });
// A Sheet is a native Modal, which covers anything drawn by the root. While sheets are open, the newest one draws the
// toast inside itself, so errors shown from a sheet (e.g. a failed "Delete account") are visible.
type ToastHost = { toast: ToastState | null; dismiss: () => void; sheets: number[]; openSheet: () => number; closeSheet: (id: number) => void };
const ToastHostContext = createContext<ToastHost>({ toast: null, dismiss: () => {}, sheets: [], openSheet: () => 0, closeSheet: () => {} });
let nextSheetId = 1;

function ToastView({ toast, dismiss }: { toast: ToastState; dismiss: () => void }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const isError = toast.icon === "alert-circle" || toast.icon === "warning";
  return (
    <Animated.View entering={FadeIn} exiting={FadeOut} style={[s.toast, { bottom: insets.bottom + 90 }]} pointerEvents="box-none">
      <View style={s.toastInner} testID="toast" accessibilityLiveRegion="polite" accessibilityRole={isError ? "alert" : undefined}>
        <Icon name={toast.icon ?? "checkmark-circle"} size={18} color={isError ? colors.error : colors.success} />
        <Text style={s.toastText} numberOfLines={3}>{toast.msg}</Text>
        {toast.actionTitle && (
          <Pressable onPress={() => { toast.onAction?.(); dismiss(); }} hitSlop={8} testID="toast-action"><Text style={s.toastAction}>{toast.actionTitle}</Text></Pressable>
        )}
      </View>
    </Animated.View>
  );
}

function SheetToast({ visible }: { visible: boolean }) {
  const host = useContext(ToastHostContext);
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    const sheetId = host.openSheet(); setId(sheetId);
    return () => { host.closeSheet(sheetId); setId(null); };
  }, [visible]);
  if (!host.toast || id === null || host.sheets[host.sheets.length - 1] !== id) return null;
  return <ToastView toast={host.toast} dismiss={host.dismiss} />;
}
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [sheets, setSheets] = useState<number[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((msg: string, opts?: { icon?: IconName; actionTitle?: string; onAction?: () => void }) => {
    setToast({ msg, ...opts });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), opts?.actionTitle ? 5000 : 2600);
  }, []);
  const value = useMemo(() => ({ show }), [show]);
  const dismiss = useCallback(() => setToast(null), []);
  const openSheet = useCallback(() => { const id = nextSheetId++; setSheets(x => [...x, id]); return id; }, []);
  const closeSheet = useCallback((id: number) => setSheets(x => x.filter(y => y !== id)), []);
  const host = useMemo(() => ({ toast, dismiss, sheets, openSheet, closeSheet }), [toast, dismiss, sheets, openSheet, closeSheet]);
  return (
    <ToastContext.Provider value={value}>
      <ToastHostContext.Provider value={host}>
        {children}
        {toast && sheets.length === 0 && <ToastView toast={toast} dismiss={dismiss} />}
      </ToastHostContext.Provider>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

// --- styles ------------------------------------------------------------------
const createStyles = (colors: ThemeColors) => StyleSheet.create({
  btn: { borderRadius: radius.pill, alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.lg },
  btnInner: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  btnText: { fontWeight: "700" },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: colors.border, ...shadow.card },
  sectionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: spacing.sm },
  sectionTitle: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  sectionAction: { fontSize: fontSize.sm, fontWeight: "700", color: colors.brandPrimary },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, backgroundColor: colors.surface, minHeight: 44 },
  headerSide: { minWidth: 40, minHeight: 40, justifyContent: "center", flexShrink: 0 },
  headerCenter: { position: "absolute", left: 92, right: 92, bottom: spacing.sm, alignItems: "center", justifyContent: "center", minHeight: 40 },
  headerTitle: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  headerSub: { fontSize: fontSize.xs, color: colors.textSecondary, marginTop: 1 },
  macroCard: { flex: 1, padding: spacing.md, gap: 6 },
  macroTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  macroLabel: { fontSize: fontSize.xs, fontWeight: "700", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.4 },
  macroValue: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface },
  macroTarget: { fontSize: fontSize.xs, fontWeight: "600", color: colors.muted },
  macroLeft: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  statCard: { flex: 1, flexBasis: 0, minWidth: 0, gap: 4, padding: spacing.md, height: 112, justifyContent: "space-between" },
  statTop: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  statIcon: { width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  statLabel: { fontSize: fontSize.xs, fontWeight: "700", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.4, flexShrink: 1 },
  statValue: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, marginTop: 2 },
  statSub: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  state: { alignItems: "center", paddingVertical: spacing.xxl, paddingHorizontal: spacing.xl, gap: spacing.sm },
  stateIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center", marginBottom: spacing.xs },
  stateTitle: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  stateMsg: { fontSize: fontSize.sm, color: colors.textSecondary, textAlign: "center", lineHeight: 20 },
  premium: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: colors.premium, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, flexShrink: 0, alignSelf: "flex-start", minHeight: 24 },
  premiumText: { color: colors.onSurfaceInverse, fontSize: fontSize.xs, fontWeight: "800", flexShrink: 0 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: spacing.md, height: 36, borderRadius: radius.pill, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  chipText: { fontSize: fontSize.sm, fontWeight: "700", color: colors.onSurface },
  seg: { flexDirection: "row", backgroundColor: colors.surfaceTertiary, borderRadius: radius.pill, padding: 3 },
  segItem: { flex: 1, height: 34, alignItems: "center", justifyContent: "center", borderRadius: radius.pill },
  segOn: { backgroundColor: colors.surfaceSecondary, ...shadow.card },
  segText: { fontSize: fontSize.sm, fontWeight: "700", color: colors.textSecondary },
  fieldLabel: { fontSize: fontSize.sm, fontWeight: "700", color: colors.onSurface },
  fieldHint: { fontSize: fontSize.xs, color: colors.textSecondary },
  input: { backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: spacing.lg, height: touch.button, fontSize: fontSize.md, color: colors.onSurface },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.lg, minHeight: 56 },
  rowIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  rowTitle: { fontSize: fontSize.md, fontWeight: "700", color: colors.onSurface },
  rowSub: { fontSize: fontSize.sm, color: colors.textSecondary, marginTop: 2 },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { flexShrink: 1, backgroundColor: colors.surfaceSecondary, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  sheetBody: { flexShrink: 1, flexGrow: 0, minHeight: 0 },
  sheetFooter: { flexShrink: 0, paddingTop: spacing.md },
  grabber: { width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, alignSelf: "center", marginBottom: spacing.md },
  sheetTitle: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface, marginBottom: spacing.md },
  toast: { position: "absolute", left: spacing.lg, right: spacing.lg },
  toastInner: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceInverse, borderRadius: radius.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, ...shadow.raised },
  toastText: { flex: 1, color: colors.onSurfaceInverse, fontWeight: "600", fontSize: fontSize.sm },
  toastAction: { color: colors.brandSecondary, fontWeight: "800", fontSize: fontSize.sm },
});
