import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { Button } from "@/src/ui";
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
    } catch (e) { setErr(authMessage(e, "Couldn't send the code.")); }
    finally { setBusy(false); }
  }

  return (
    <AuthScreen buddy="neutral">
      <Text style={styles.title}>Reset your password</Text>
      <Text style={styles.subtitle}>We'll email you a 6-digit code.</Text>
      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <TextInput testID="forgot-email-input" value={email} onChangeText={setEmail} style={styles.input}
          autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress"
          placeholder="you@example.com" placeholderTextColor={colors.muted} returnKeyType="send" onSubmitEditing={submit} />
      </View>
      {err && <Text style={styles.err} accessibilityRole="alert">{err}</Text>}
      <Button title="Send code" size="lg" onPress={submit} loading={busy} style={styles.cta} testID="forgot-submit-button" />
      <Pressable accessibilityRole="button" style={styles.linkRow} onPress={() => router.replace("/(auth)/login")}><Text style={styles.link}>Back to log in</Text></Pressable>
    </AuthScreen>
  );
}
