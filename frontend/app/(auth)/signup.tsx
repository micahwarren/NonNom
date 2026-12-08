import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useAuth } from "@/src/auth-context";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles, ThemeColors, fontSize, spacing } from "@/src/theme";
import { Button, Icon } from "@/src/ui";

export default function Signup() {
  const { colors, styles: auth } = useThemeStyles(createAuthStyles);
  const { styles } = useThemeStyles(createStyles);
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
    setErr(null);
    if (!agree) { setErr("Please accept the Terms of Service and Privacy Policy to continue."); return; }
    if (password.length < 8) { setErr("Use a password with at least 8 characters."); return; }
    setBusy(true);
    try {
      const result = await signUp(email.trim(), password, name.trim(), invite.trim() || undefined);
      if (result === "confirm_email") router.replace({ pathname: "/(auth)/check-email", params: { email: email.trim(), kind: "signup" } } as any);
    }
    catch (e: any) { setErr(e.message ?? "Signup failed"); }
    finally { setBusy(false); }
  }

  return (
    <AuthScreen buddy="celebrating">
      <Text style={auth.title}>Create your account</Text>

      <View style={auth.field}>
        <Text style={auth.label}>Name</Text>
        <TextInput testID="signup-name-input" value={name} onChangeText={setName}
          style={auth.input} autoComplete="name" textContentType="givenName"
          placeholder="What should we call you?" placeholderTextColor={colors.muted} />
      </View>
      <View style={auth.field}>
        <Text style={auth.label}>Email</Text>
        <TextInput testID="signup-email-input" value={email} onChangeText={setEmail}
          style={auth.input} autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress"
          placeholder="you@example.com" placeholderTextColor={colors.muted} />
      </View>
      <View style={auth.field}>
        <Text style={auth.label}>Password</Text>
        <TextInput testID="signup-password-input" value={password} onChangeText={setPassword}
          style={auth.input} secureTextEntry autoComplete="new-password" textContentType="newPassword"
          placeholder="At least 8 characters" placeholderTextColor={colors.muted} />
      </View>
      <View style={auth.field}>
        <Text style={auth.label}>Invite code <Text style={styles.optional}>(optional)</Text></Text>
        <TextInput testID="signup-invite-input" value={invite} onChangeText={setInvite} style={auth.input}
          autoCapitalize="characters" autoCorrect={false} placeholder="From a friend" placeholderTextColor={colors.muted} />
      </View>

      <Pressable testID="signup-agree" onPress={() => setAgree(a => !a)} style={styles.agreeRow} accessibilityRole="checkbox" accessibilityState={{ checked: agree }} accessibilityLabel="I agree to the Terms of Service and Privacy Policy">
        <View style={[styles.checkbox, agree && styles.checkboxOn]}>{agree && <Icon name="checkmark" size={16} color={colors.onBrandPrimary} />}</View>
        <Text style={styles.agreeText}>
          I agree to the <Text style={styles.inlineLink} onPress={() => router.push("/legal?doc=terms" as any)} testID="signup-terms-link">Terms of Service</Text> and <Text style={styles.inlineLink} onPress={() => router.push("/legal?doc=privacy" as any)} testID="signup-privacy-link">Privacy Policy</Text>. NomNom gives nutrition estimates, not medical advice.
        </Text>
      </Pressable>

      {err && <Text style={auth.err} testID="signup-error" accessibilityRole="alert">{err}</Text>}

      <Button title="Create account" size="lg" onPress={submit} loading={busy} style={auth.cta} testID="signup-submit-button" />
      <Link href="/(auth)/login" asChild>
        <Pressable testID="go-to-login" style={auth.linkRow}>
          <Text style={[auth.link, auth.linkMuted]}>Already have an account? <Text style={auth.link}>Log in</Text></Text>
        </Pressable>
      </Link>
    </AuthScreen>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  optional: { color: colors.textSecondary, fontWeight: "600" },
  agreeRow: { flexDirection: "row", gap: spacing.md, alignItems: "flex-start", minHeight: 44, paddingVertical: spacing.xs },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center", marginTop: 1 },
  checkboxOn: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  agreeText: { flex: 1, fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 20 },
  inlineLink: { color: colors.brandPrimary, fontWeight: "700" },
});
