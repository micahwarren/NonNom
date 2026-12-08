import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useAuth } from "@/src/auth-context";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { Button } from "@/src/ui";
import { AUTH_REDIRECT, supabase } from "@/src/supabase";
import { upgradedFromLegacy } from "@/src/auth-storage";

export default function Login() {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const { signIn } = useAuth();
  const router = useRouter();
  const { notice } = useLocalSearchParams<{ notice?: string }>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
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

  return (
    <AuthScreen>
      <Text style={styles.title}>Welcome back</Text>
      {upgradedFromLegacy && <Text style={styles.note} testID="login-upgraded">NomNom just got a big update, so please log in once more. Your history is all here.</Text>}

      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <TextInput
          testID="login-email-input"
          value={email} onChangeText={setEmail}
          style={styles.input} autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress"
          placeholder="you@example.com" placeholderTextColor={colors.muted}
        />
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>Password</Text>
        <TextInput
          testID="login-password-input"
          value={password} onChangeText={setPassword}
          style={styles.input} secureTextEntry autoComplete="current-password" textContentType="password"
          placeholder="Your password" placeholderTextColor={colors.muted}
          returnKeyType="go" onSubmitEditing={submit}
        />
      </View>

      <Link href={{ pathname: "/(auth)/forgot-password", params: email.trim() ? { email: email.trim() } : {} } as any} asChild>
        <Pressable testID="go-to-forgot-password" hitSlop={8} style={{ alignSelf: "flex-end" }}><Text style={styles.link}>Forgot password?</Text></Pressable>
      </Link>

      {typeof notice === "string" && !err && <Text style={styles.note}>{notice}</Text>}
      {err && <Text style={styles.err} testID="login-error" accessibilityRole="alert">{err}</Text>}

      <Button title="Log in" size="lg" onPress={submit} loading={busy} style={styles.cta} testID="login-submit-button" />

      <Link href="/(auth)/signup" asChild>
        <Pressable testID="go-to-signup" style={styles.linkRow}>
          <Text style={[styles.link, styles.linkMuted]}>New here? <Text style={styles.link}>Create an account</Text></Text>
        </Pressable>
      </Link>
    </AuthScreen>
  );
}
