import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet, KeyboardAvoidingView, Platform, ScrollView, ActivityIndicator } from "react-native";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/src/auth-context";
import { useThemeStyles, ThemeColors, spacing, radius, fontSize, shadow } from "@/src/theme";
import { AuthField, NomStage, SoftBackdrop, nomMood } from "@/src/launch-ui";
import { AppleSignInBlock } from "@/src/apple-signin";
import { AUTH_REDIRECT, supabase } from "@/src/supabase";
import { upgradedFromLegacy } from "@/src/auth-storage";

export default function Login() {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { signIn } = useAuth();
  const router = useRouter();
  const { notice } = useLocalSearchParams<{ notice?: string }>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setErr(null); setBusy(true);
    try { await signIn(email.trim(), password); }
    catch (e: any) {
      const message: string = e.message ?? "Login failed";
      if (/confirm your email/i.test(message)) {
        // Signed up but never entered the code: send a fresh one and go straight to the code screen.
        const address = email.trim();
        await supabase().auth.resend({ type: "signup", email: address, options: { emailRedirectTo: AUTH_REDIRECT } }).catch(() => {});
        router.push({ pathname: "/(auth)/check-email", params: { email: address, kind: "signup" } } as any);
        return;
      }
      setErr(message);
    }
    finally { setBusy(false); }
  }

  // Nom reacts to the moment (cosmetic only): waiting → checking → oops.
  const nom = err ? nomMood("sad", "slow_idle") : busy ? nomMood("energetic", "bounce") : nomMood("happy", "bounce");
  const line = err ? "Hmm, that didn't work. Want to try again?" : busy ? "Opening the door…" : "Good to see you again.";

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: colors.surface }}>
      <SoftBackdrop />
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.lg }]} keyboardShouldPersistTaps="handled">
        <NomStage nom={nom} size={140} line={line} equipped={{ shape: "shape_squircle" }} testID="login-nom" />
        <Text style={styles.title}>Welcome back</Text>
        {upgradedFromLegacy && <Text style={styles.note} testID="login-upgraded">NomNom just got a big update, so please log in once more. Your history is all here.</Text>}

        <View style={styles.card}>
          <AppleSignInBlock mode="login" onError={setErr} onBusy={setBusy} disabled={busy} />
          <AuthField icon="mail-outline" label="Email" testID="login-email-input" value={email} onChangeText={setEmail}
            autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" placeholder="you@example.com" />
          <AuthField icon="lock-closed-outline" label="Password" secure testID="login-password-input" value={password} onChangeText={setPassword}
            autoComplete="current-password" textContentType="password" placeholder="Your password" onSubmitEditing={submit} returnKeyType="go" />
          <Link href={{ pathname: "/(auth)/forgot-password", params: email.trim() ? { email: email.trim() } : {} } as any} asChild>
            <Pressable testID="go-to-forgot-password" accessibilityRole="link" hitSlop={8} style={styles.forgot}>
              <Text style={styles.link}>Forgot password?</Text>
            </Pressable>
          </Link>
        </View>

        {typeof notice === "string" && !err && <Text style={styles.note}>{notice}</Text>}
        {err && <Text style={styles.err} testID="login-error" accessibilityRole="alert">{err}</Text>}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}>
        <Pressable testID="login-submit-button" style={({ pressed }) => [styles.cta, pressed && styles.pressed, busy && { opacity: 0.85 }]} onPress={submit} disabled={busy} accessibilityRole="button" accessibilityLabel="Log in">
          {busy ? <ActivityIndicator color={colors.onBrandPrimary} /> : <Text style={styles.ctaText}>Log in</Text>}
        </Pressable>
        <Link href="/(auth)/signup" asChild>
          <Pressable testID="go-to-signup" style={styles.footerLink}><Text style={styles.footerText}>New here? <Text style={styles.link}>Create an account</Text></Text></Pressable>
        </Link>
      </View>
    </KeyboardAvoidingView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing.xl, width: "100%", maxWidth: 480, alignSelf: "center" },
  title: { fontSize: fontSize.display, fontWeight: "800", color: colors.onSurface, textAlign: "center", letterSpacing: -1 },
  note: { color: colors.textSecondary, textAlign: "center", fontWeight: "600", fontSize: fontSize.sm, lineHeight: 20 },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.xl, padding: spacing.lg, gap: spacing.md, borderWidth: 1, borderColor: colors.border, ...shadow.card },
  forgot: { minHeight: 44, justifyContent: "center", alignSelf: "flex-end" },
  link: { color: colors.brandPrimary, fontWeight: "700" },
  err: { color: colors.error, textAlign: "center", fontWeight: "600", lineHeight: 20 },
  footer: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, gap: spacing.xs, backgroundColor: colors.surface, width: "100%", maxWidth: 480, alignSelf: "center" },
  cta: { backgroundColor: colors.brandPrimary, height: 56, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", ...shadow.brand },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.9 },
  ctaText: { color: colors.onBrandPrimary, fontSize: fontSize.lg, fontWeight: "800" },
  footerLink: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  footerText: { color: colors.textSecondary, fontWeight: "600", fontSize: fontSize.sm },
});
