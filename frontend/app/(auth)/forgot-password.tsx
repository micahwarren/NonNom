import React, { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeStyles, ThemeColors, spacing, radius, fontSize, shadow } from "@/src/theme";
import { AuthField, NomStage, SoftBackdrop, nomMood } from "@/src/launch-ui";
import { AUTH_REDIRECT, authMessage, supabase } from "@/src/supabase";

// Password reset goes through Supabase Auth: it emails a code/link, and the check-email screen (kind "reset") takes it
// from there (app/auth/callback.tsx handles the link).
export default function ForgotPassword() {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(typeof params.email === "string" ? params.email : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setErr("Enter the email you signed up with."); return; }
    setErr(null); setBusy(true);
    try {
      const { error } = await supabase().auth.resetPasswordForEmail(address, { redirectTo: `${AUTH_REDIRECT}?next=reset` });
      if (error) throw error;
      router.replace({ pathname: "/(auth)/check-email", params: { email: address, kind: "reset" } } as any);
    } catch (e) { setErr(authMessage(e, "Couldn't send the code.")); }
    finally { setBusy(false); }
  }

  const nom = err ? nomMood("sad", "slow_idle") : busy ? nomMood("energetic", "bounce") : nomMood("neutral", "idle");
  const line = err ? "Hmm, one thing to fix below." : "Happens to everyone. Let's get you back in.";

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: colors.surface }}>
      <SoftBackdrop />
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.xl }]} keyboardShouldPersistTaps="handled">
        <NomStage nom={nom} size={104} line={line} testID="reset-nom" />
        <Text style={styles.title}>Reset your password</Text>
        <Text style={styles.subtitle}>We'll email you a 6-digit code.</Text>
        <View style={styles.card}>
          <AuthField icon="mail-outline" label="Email" testID="forgot-email-input" accessibilityLabel="Email" value={email} onChangeText={setEmail} editable={!busy}
            autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress"
            placeholder="you@example.com" onSubmitEditing={submit} returnKeyType="send" />
        </View>
        {err && <Text testID="forgot-error" accessibilityRole="alert" style={styles.error}>{err}</Text>}
        <Pressable testID="forgot-submit-button" accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={submit} style={({ pressed }) => [styles.button, pressed && styles.pressed, busy && { opacity: 0.6 }]}>
          {busy ? <ActivityIndicator color={colors.onBrandPrimary} /> : <Text style={styles.buttonText}>Send code</Text>}
        </Pressable>
        <Link href="/(auth)/login" replace asChild><Pressable accessibilityRole="link" style={styles.linkButton}><Text style={styles.link}>Back to log in</Text></Pressable></Link>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.xl, gap: spacing.md, width: "100%", maxWidth: 480, alignSelf: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface, textAlign: "center", letterSpacing: -0.6 },
  subtitle: { fontSize: fontSize.md, lineHeight: 22, color: colors.textSecondary, textAlign: "center" },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.xl, padding: spacing.lg, gap: spacing.md, borderWidth: 1, borderColor: colors.border, ...shadow.card },
  button: { backgroundColor: colors.brandPrimary, height: 56, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", marginTop: spacing.sm, ...shadow.brand },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.9 },
  buttonText: { color: colors.onBrandPrimary, fontSize: fontSize.lg, fontWeight: "800" },
  linkButton: { minHeight: 44, justifyContent: "center" },
  link: { color: colors.brandPrimary, textAlign: "center", fontWeight: "700" },
  error: { color: colors.error, textAlign: "center", fontWeight: "600" },
});
