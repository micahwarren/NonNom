import React, { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { AUTH_REDIRECT, authMessage, supabase } from "@/src/supabase";

export default function ForgotPassword() {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(typeof params.email === "string" ? params.email : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    const address = email.trim();
    if (!address.includes("@")) { setErr("Enter the email you signed up with."); return; }
    setErr(null); setBusy(true);
    try {
      const { error } = await supabase().auth.resetPasswordForEmail(address, { redirectTo: `${AUTH_REDIRECT}?next=reset` });
      if (error) throw error;
      router.replace({ pathname: "/(auth)/check-email", params: { email: address, kind: "reset" } } as any);
    } catch (e) { setErr(authMessage(e, "Couldn't send the reset email.")); }
    finally { setBusy(false); }
  }

  return (
    <AuthScreen buddy="neutral">
      <Text style={styles.title}>Forgot password?</Text>
      <Text style={styles.subtitle}>We'll email you a link to choose a new one. Open it on this phone.</Text>
      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <TextInput testID="forgot-email-input" value={email} onChangeText={setEmail} style={styles.input}
          autoCapitalize="none" autoComplete="email" keyboardType="email-address" placeholder="you@example.com" placeholderTextColor={colors.muted} />
      </View>
      {err && <Text style={styles.err} accessibilityRole="alert">{err}</Text>}
      <Pressable testID="forgot-submit-button" style={({ pressed }) => [styles.cta, pressed && styles.pressed]} onPress={submit} disabled={busy}>
        {busy ? <ActivityIndicator color={colors.onBrandPrimary} /> : <Text style={styles.ctaText}>Send reset link</Text>}
      </Pressable>
      <Pressable onPress={() => router.replace("/(auth)/login")}><Text style={styles.link}>Back to log in</Text></Pressable>
    </AuthScreen>
  );
}
