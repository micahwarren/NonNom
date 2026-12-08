import React, { useState } from "react";
import { Pressable, Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { AUTH_REDIRECT, authMessage, supabase } from "@/src/supabase";

export default function CheckEmail() {
  const { styles } = useThemeStyles(createAuthStyles);
  const router = useRouter();
  const { email = "", kind = "signup" } = useLocalSearchParams<{ email?: string; kind?: string }>();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = kind === "reset";

  async function resend() {
    if (!email || busy) return;
    setBusy(true); setNote(null);
    try {
      const { error } = reset
        ? await supabase().auth.resetPasswordForEmail(email, { redirectTo: `${AUTH_REDIRECT}?next=reset` })
        : await supabase().auth.resend({ type: "signup", email, options: { emailRedirectTo: AUTH_REDIRECT } });
      if (error) throw error;
      setNote("Sent again. It can take a minute to arrive.");
    } catch (e) { setNote(authMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <AuthScreen buddy="celebrating">
      <Text style={styles.title}>Check your email</Text>
      <Text style={styles.subtitle}>
        {reset ? "We sent a password reset link to " : "We sent a confirmation link to "}
        <Text style={{ fontWeight: "800" }}>{email || "your inbox"}</Text>
        {". Open it on this phone to "}{reset ? "choose a new password." : "finish creating your account."}
        {"\n\nNot there? Check your spam folder."}
      </Text>
      {note && <Text style={styles.note}>{note}</Text>}
      <Pressable testID="check-email-resend" onPress={resend} disabled={busy}><Text style={styles.link}>{busy ? "Sending…" : "Resend email"}</Text></Pressable>
      <Pressable onPress={() => router.replace("/(auth)/login")}><Text style={styles.link}>Back to log in</Text></Pressable>
    </AuthScreen>
  );
}
