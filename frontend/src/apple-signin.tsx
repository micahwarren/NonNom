// "Continue with Apple" — official AppleAuthenticationButton (Apple HIG compliant), iOS only, followed by an "OR" divider.
// Renders nothing on Android/web, where Sign in with Apple isn't available in this app.
import React, { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import * as AppleAuthentication from "expo-apple-authentication";
import { useThemeStyles, ThemeColors, spacing, fontSize, radius } from "@/src/theme";
import { useAuth } from "@/src/auth-context";

export function AppleSignInBlock({ mode, onError, onBusy, disabled, requireAgree }: { mode: "login" | "signup"; onError: (m: string) => void; onBusy?: (b: boolean) => void; disabled?: boolean; requireAgree?: () => boolean }) {
  const { scheme, styles } = useThemeStyles(createStyles);
  const { signInWithApple } = useAuth();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    AppleAuthentication.isAvailableAsync().then(setAvailable).catch(() => setAvailable(false));
  }, []);
  if (!available) return null;

  async function run() {
    if (disabled) return;
    if (requireAgree && !requireAgree()) return;
    onBusy?.(true);
    try {
      const cred = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      });
      if (!cred.identityToken) throw new Error("Apple didn't return a sign-in token. Please try again.");
      // Apple sends the name ONLY on the very first authorization; forward it so the account gets a display name.
      const name = [cred.fullName?.givenName, cred.fullName?.familyName].filter(Boolean).join(" ") || null;
      await signInWithApple(cred.identityToken, cred.authorizationCode ?? null, name);
    } catch (e: any) {
      if (e?.code === "ERR_REQUEST_CANCELED" || e?.code === "ERR_CANCELED") return; // user dismissed the sheet
      onError(e?.message ?? "Sign in with Apple failed. Please try again.");
    } finally { onBusy?.(false); }
  }

  return (
    <View style={styles.wrap} testID="apple-signin-block">
      <AppleAuthentication.AppleAuthenticationButton
        buttonType={mode === "signup" ? AppleAuthentication.AppleAuthenticationButtonType.SIGN_UP : AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
        buttonStyle={scheme === "dark" ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
        cornerRadius={radius.lg}
        style={styles.button}
        onPress={run}
        testID="apple-signin-button"
      />
      <View style={styles.dividerRow}>
        <View style={styles.line} />
        <Text style={styles.or}>OR</Text>
        <View style={styles.line} />
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { gap: spacing.md, marginBottom: spacing.xs },
  button: { width: "100%", height: 52 },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  line: { flex: 1, height: 1, backgroundColor: colors.border },
  or: { fontSize: fontSize.xs, fontWeight: "800", letterSpacing: 1.5, color: colors.muted },
});
