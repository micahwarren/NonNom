// Reached after entering the code from a password-reset email (or via auth/callback for a link); both sign in
// with a short-lived recovery session.
// After saving, every session is signed out (Buildly does the same) and the user logs in with the new password.
import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { Button } from "@/src/ui";
import { authMessage, supabase } from "@/src/supabase";

export default function ResetPassword() {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit() {
    if (password.length < 8) { setErr("Use at least 8 characters."); return; }
    if (password !== confirm) { setErr("The passwords don't match."); return; }
    setErr(null); setBusy(true);
    try {
      const { data } = await supabase().auth.getSession();
      if (!data.session) throw new Error("Your reset session has expired. Request a new code.");
      const { error } = await supabase().auth.updateUser({ password });
      if (error) throw error;
      await supabase().auth.signOut({ scope: "global" }).catch(() => supabase().auth.signOut({ scope: "local" }));
      setDone(true);
    } catch (e) { setErr(authMessage(e, "Couldn't save your new password.")); }
    finally { setBusy(false); }
  }

  if (done) return (
    <AuthScreen buddy="celebrating">
      <Text style={styles.title}>Password updated</Text>
      <Text style={styles.subtitle}>Log in with it to continue.</Text>
      <Button title="Log in" size="lg" onPress={() => router.replace("/(auth)/login")} style={styles.cta} />
    </AuthScreen>
  );

  return (
    <AuthScreen buddy="neutral">
      <Text style={styles.title}>Choose a new password</Text>
      <View style={styles.field}>
        <Text style={styles.label}>New password</Text>
        <TextInput testID="reset-password-input" value={password} onChangeText={setPassword} style={styles.input} secureTextEntry
          autoComplete="new-password" textContentType="newPassword" placeholder="At least 8 characters" placeholderTextColor={colors.muted} />
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>Confirm new password</Text>
        <TextInput testID="reset-confirm-input" value={confirm} onChangeText={setConfirm} style={styles.input} secureTextEntry
          autoComplete="new-password" textContentType="newPassword" placeholder="Type it again" returnKeyType="done" onSubmitEditing={submit} placeholderTextColor={colors.muted} />
      </View>
      {err && <Text style={styles.err} accessibilityRole="alert">{err}</Text>}
      <Button title="Save password" size="lg" onPress={submit} loading={busy} style={styles.cta} testID="reset-submit-button" />
      <Pressable accessibilityRole="button" style={styles.linkRow} onPress={() => router.replace("/(auth)/forgot-password")}><Text style={styles.link}>Request a new code</Text></Pressable>
    </AuthScreen>
  );
}
