import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet, KeyboardAvoidingView, Platform, ScrollView, ActivityIndicator } from "react-native";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/src/auth-context";
import { useThemeStyles, ThemeColors, spacing, radius, fontSize, shadow } from "@/src/theme";
import { Icon } from "@/src/ui";
import { AuthField, NomStage, SoftBackdrop, haptic, nomMood } from "@/src/launch-ui";
import { AppleSignInBlock } from "@/src/apple-signin";

const AGREE_MSG = "Please accept the Terms of Service and Privacy Policy to continue.";

export default function Signup() {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { signUp } = useAuth();
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const [invite, setInvite] = useState(typeof ref === "string" ? ref.toUpperCase() : "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [agree, setAgree] = useState(false);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setErr(null);
    if (!agree) { setErr(AGREE_MSG); return; }
    if (password.length < 8) { setErr("Use a password with at least 8 characters."); return; }
    setBusy(true);
    try {
      const result = await signUp(email.trim(), password, name.trim(), invite.trim() || undefined);
      if (result === "confirm_email") router.replace({ pathname: "/(auth)/check-email", params: { email: email.trim(), kind: "signup" } } as any);
    }
    catch (e: any) { setErr(e.message ?? "Signup failed"); }
    finally { setBusy(false); }
  }

  // Nom reacts to the moment (cosmetic only).
  const nom = err ? nomMood("sad", "slow_idle") : busy ? nomMood("energetic", "bounce") : agree ? nomMood("joyful", "celebrate", ["sparkles"]) : nomMood("joyful", "bounce");
  const line = err ? "Almost! Check the details above and try again." : busy ? "Setting up your spot…" : agree ? "Yes! Let's get glowing together." : "Eat well, keep me glowing.";

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: colors.surface }}>
      <SoftBackdrop />
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.lg }]} keyboardShouldPersistTaps="handled">
        <NomStage nom={nom} size={128} line={line} testID="signup-nom" />
        <Text style={styles.title}>Create your account</Text>

        <View style={styles.card}>
          <AppleSignInBlock mode="signup" onError={setErr} onBusy={setBusy} disabled={busy} requireAgree={() => { if (!agree) { setErr(AGREE_MSG); return false; } return true; }} />
          <AuthField icon="person-outline" label="Name" testID="signup-name-input" value={name} onChangeText={setName} placeholder="What should we call you?" autoComplete="name" textContentType="givenName" />
          <AuthField icon="mail-outline" label="Email" testID="signup-email-input" value={email} onChangeText={setEmail}
            autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" placeholder="you@example.com" />
          <AuthField icon="lock-closed-outline" label="Password" secure testID="signup-password-input" value={password} onChangeText={setPassword}
            autoComplete="new-password" textContentType="newPassword" placeholder="At least 8 characters" />
          <AuthField icon="gift-outline" label={<>Invite code <Text style={{ color: colors.textSecondary, fontWeight: "600" }}>(optional)</Text></>} testID="signup-invite-input" value={invite} onChangeText={setInvite} autoCapitalize="characters" autoCorrect={false} placeholder="From a friend" />
        </View>

        <View style={styles.agreeRow}>
          <Pressable testID="signup-agree" onPress={() => { haptic("select"); setAgree(a => !a); }} style={styles.checkboxTap} accessibilityRole="checkbox" accessibilityState={{ checked: agree }} accessibilityLabel="I agree to the Terms of Service and Privacy Policy">
            <View style={[styles.checkbox, agree && styles.checkboxOn]}>{agree && <Icon name="checkmark" size={16} color={colors.onBrandPrimary} />}</View>
          </Pressable>
          <Text style={styles.agreeText}>I agree to the <Text style={styles.inlineLink} onPress={() => router.push("/legal?doc=terms" as any)} testID="signup-terms-link" accessibilityRole="link">Terms of Service</Text> and <Text style={styles.inlineLink} onPress={() => router.push("/legal?doc=privacy" as any)} testID="signup-privacy-link" accessibilityRole="link">Privacy Policy</Text>. I am 18 or older. NomNom gives nutrition estimates, not medical advice.</Text>
        </View>

        {err && <Text style={styles.err} testID="signup-error" accessibilityRole="alert">{err}</Text>}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}>
        <Pressable testID="signup-submit-button" style={({ pressed }) => [styles.cta, pressed && styles.pressed, busy && { opacity: 0.85 }]} onPress={submit} disabled={busy} accessibilityRole="button" accessibilityLabel="Create account">
          {busy ? <ActivityIndicator color={colors.onBrandPrimary} /> : <Text style={styles.ctaText}>Create account</Text>}
        </Pressable>
        <Link href="/(auth)/login" asChild>
          <Pressable testID="go-to-login" style={styles.footerLink}><Text style={styles.footerText}>Already have an account? <Text style={styles.inlineLink}>Log in</Text></Text></Pressable>
        </Link>
      </View>
    </KeyboardAvoidingView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing.xl, width: "100%", maxWidth: 480, alignSelf: "center" },
  title: { fontSize: fontSize.display, fontWeight: "800", color: colors.onSurface, textAlign: "center", letterSpacing: -1 },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.xl, padding: spacing.lg, gap: spacing.md, borderWidth: 1, borderColor: colors.border, ...shadow.card },
  footer: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, gap: spacing.xs, backgroundColor: colors.surface, width: "100%", maxWidth: 480, alignSelf: "center" },
  cta: { backgroundColor: colors.brandPrimary, height: 56, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", ...shadow.brand },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.9 },
  ctaText: { color: colors.onBrandPrimary, fontSize: fontSize.lg, fontWeight: "800" },
  footerLink: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  footerText: { color: colors.textSecondary, fontWeight: "600", fontSize: fontSize.sm },
  err: { color: colors.error, textAlign: "center", fontWeight: "600", lineHeight: 20 },
  agreeRow: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start", minHeight: 44, paddingVertical: spacing.xs },
  checkboxTap: { width: 44, height: 44, alignItems: "center", justifyContent: "flex-start", paddingTop: 1, marginLeft: -10, marginRight: -10 },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: colors.borderStrong, backgroundColor: colors.surfaceSecondary, alignItems: "center", justifyContent: "center" },
  checkboxOn: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  agreeText: { flex: 1, fontSize: fontSize.sm, color: colors.onSurfaceSecondary, lineHeight: 19 },
  inlineLink: { color: colors.brandPrimary, fontWeight: "700" },
});
