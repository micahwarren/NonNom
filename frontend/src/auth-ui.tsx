// Shared look for the account screens (forgot password, check email, link callback, reset password).
import React from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BuddyAvatar } from "./buddy";
import { radius, spacing, ThemeColors, useThemeStyles } from "./theme";

export const createAuthStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.xl, gap: spacing.md },
  petWrap: { alignItems: "center", marginBottom: spacing.md },
  title: { fontSize: 30, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  subtitle: { fontSize: 15, color: colors.muted, textAlign: "center", marginBottom: spacing.lg, lineHeight: 21 },
  field: { gap: spacing.xs },
  label: { fontSize: 13, color: colors.onSurfaceSecondary, fontWeight: "600" },
  input: {
    backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.lg,
    borderWidth: 1.5, borderColor: colors.border, fontSize: 16, color: colors.onSurface,
  },
  cta: {
    backgroundColor: colors.brandPrimary, paddingVertical: spacing.lg,
    borderRadius: radius.pill, alignItems: "center", marginTop: spacing.md,
    shadowColor: colors.brandPrimary, shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35, shadowRadius: 12, elevation: 4,
  },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.9 },
  ctaText: { color: colors.onBrandPrimary, fontSize: 17, fontWeight: "800" },
  link: { color: colors.brandPrimary, textAlign: "center", fontWeight: "700", marginTop: spacing.md },
  err: { color: colors.error, textAlign: "center", fontWeight: "600" },
  note: { color: colors.onSurfaceSecondary, textAlign: "center", fontWeight: "600" },
});

export function AuthScreen({ buddy = "doing_well", children }: { buddy?: React.ComponentProps<typeof BuddyAvatar>["state"]; children: React.ReactNode }) {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]} keyboardShouldPersistTaps="handled">
        <View style={styles.petWrap}><BuddyAvatar state={buddy} size={130} /></View>
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
