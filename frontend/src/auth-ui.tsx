// Shared look for the account screens (log in, sign up, forgot password, check email, link callback, reset password).
import React from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BuddyAvatar } from "./buddy";
import { fontSize, spacing, ThemeColors, useThemeStyles } from "./theme";

export const createAuthStyles = (colors: ThemeColors) => StyleSheet.create({
  scroll: { flexGrow: 1, justifyContent: "center", paddingHorizontal: spacing.xl },
  wrap: { width: "100%", maxWidth: 440, alignSelf: "center", gap: spacing.md },
  petWrap: { alignItems: "center", marginBottom: spacing.xs },
  title: { fontSize: fontSize.xxl + 2, fontWeight: "800", color: colors.onSurface, textAlign: "center", letterSpacing: -0.5 },
  subtitle: { fontSize: fontSize.md, color: colors.textSecondary, textAlign: "center", lineHeight: 22, marginBottom: spacing.sm },
  strong: { fontWeight: "800", color: colors.onSurface },
  field: { gap: spacing.xs },
  label: { fontSize: fontSize.sm, color: colors.onSurface, fontWeight: "700" },
  input: {
    backgroundColor: colors.surfaceSecondary, borderRadius: 14,
    paddingHorizontal: spacing.lg, minHeight: 52,
    borderWidth: 1, borderColor: colors.border, fontSize: fontSize.md + 1, color: colors.onSurface,
  },
  cta: { marginTop: spacing.sm },
  link: { color: colors.brandPrimary, textAlign: "center", fontWeight: "700", fontSize: fontSize.md },
  linkRow: { minHeight: 44, justifyContent: "center" },
  linkMuted: { color: colors.textSecondary, fontWeight: "600" },
  err: { color: colors.error, textAlign: "center", fontWeight: "600", fontSize: fontSize.sm, lineHeight: 20 },
  note: { color: colors.textSecondary, textAlign: "center", fontWeight: "600", fontSize: fontSize.sm, lineHeight: 20 },
});

export function AuthScreen({ buddy = "doing_well", children }: { buddy?: React.ComponentProps<typeof BuddyAvatar>["state"]; children: React.ReactNode }) {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]} keyboardShouldPersistTaps="handled">
        <View style={styles.wrap}>
          <View style={styles.petWrap}><BuddyAvatar state={buddy} size={120} /></View>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
