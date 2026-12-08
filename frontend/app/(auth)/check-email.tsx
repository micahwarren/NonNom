// After sign-up or "Forgot password?": the email holds a 6-digit code that the user types in here.
// A code works wherever the email is opened (laptop, webmail), unlike a link, which has to open on this phone.
// Links still work too: auth/callback handles them, in case an older email template is in use.
import React, { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { AUTH_REDIRECT, authMessage, supabase } from "@/src/supabase";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth-context";

export default function CheckEmail() {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const router = useRouter();
  const { email = "", kind = "signup" } = useLocalSearchParams<{ email?: string; kind?: string }>();
  const reset = kind === "reset";
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false); // sign-up code accepted; only loading the profile is left
  const { setUser } = useAuth();

  // Load the new account; the router gate then moves on to onboarding.
  async function loadAccount() {
    try { setUser(await api.me()); }
    catch { setErr("Your email is confirmed, but we couldn't load your account. Check your connection and tap Continue."); }
  }

  async function verify() {
    const token = code.replace(/\D/g, "");
    if (token.length < 6) { setErr("Enter the 6-digit code from the email."); return; }
    if (!email) { setErr("Go back and enter your email again."); return; }
    setErr(null); setNote(null); setBusy(true);
    if (confirmed) { await loadAccount(); setBusy(false); return; }
    try {
      const { error } = await supabase().auth.verifyOtp({ email, token, type: reset ? "recovery" : "email" });
      if (error) throw error;
      // Recovery: a short-lived session now exists, so choose the new password.
      if (reset) { router.replace("/reset-password"); return; }
      setConfirmed(true);
      await loadAccount();
    } catch (e: any) {
      const expired = e?.code === "otp_expired" || /expired|invalid/i.test(e?.message ?? "");
      setErr(expired ? "That code is wrong or has expired. Check it, or send a new one." : authMessage(e, "Couldn't check that code."));
    } finally { setBusy(false); }
  }

  async function resend() {
    if (!email || sending) return;
    setSending(true); setErr(null); setNote(null);
    try {
      const { error } = reset
        ? await supabase().auth.resetPasswordForEmail(email, { redirectTo: `${AUTH_REDIRECT}?next=reset` })
        : await supabase().auth.resend({ type: "signup", email, options: { emailRedirectTo: AUTH_REDIRECT } });
      if (error) throw error;
      setCode("");
      setNote("New code sent. It can take a minute to arrive.");
    } catch (e) { setErr(authMessage(e)); }
    finally { setSending(false); }
  }

  return (
    <AuthScreen buddy="celebrating">
      <Text style={styles.title}>Check your email</Text>
      <Text style={styles.subtitle}>
        {"We sent a 6-digit code to "}
        <Text style={{ fontWeight: "800" }}>{email || "your inbox"}</Text>
        {reset ? ". Enter it to choose a new password." : ". Enter it to finish creating your account."}
        {"\n\nNot there? Check your spam folder."}
      </Text>
      <View style={styles.field}>
        <Text style={styles.label}>Code</Text>
        <TextInput testID="check-email-code-input" value={code} onChangeText={t => setCode(t.replace(/\D/g, "").slice(0, 10))}
          style={[styles.input, { fontSize: 24, letterSpacing: 8, textAlign: "center", fontWeight: "800" }]}
          keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" autoFocus maxLength={10}
          placeholder="123456" placeholderTextColor={colors.muted} returnKeyType="done" onSubmitEditing={verify}
          accessibilityLabel="6-digit code from the email" />
      </View>
      {err && <Text style={styles.err} accessibilityRole="alert">{err}</Text>}
      {note && <Text style={styles.note}>{note}</Text>}
      <Pressable testID="check-email-verify" accessibilityRole="button" style={({ pressed }) => [styles.cta, pressed && styles.pressed]} onPress={verify} disabled={busy}>
        {busy ? <ActivityIndicator color={colors.onBrandPrimary} /> : <Text style={styles.ctaText}>{reset || confirmed ? "Continue" : "Confirm email"}</Text>}
      </Pressable>
      <Pressable testID="check-email-resend" accessibilityRole="button" onPress={resend} disabled={sending}>
        <Text style={styles.link}>{sending ? "Sending…" : "Send a new code"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => router.replace("/(auth)/login")}><Text style={styles.link}>Back to log in</Text></Pressable>
    </AuthScreen>
  );
}
