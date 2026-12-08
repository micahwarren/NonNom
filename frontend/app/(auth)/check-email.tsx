// After sign-up or "Forgot password?": the email holds a 6-digit code that the user types in here.
// A code works wherever the email is opened (laptop, webmail), unlike a link, which has to open on this phone.
// Links still work too: auth/callback handles them, in case an older email template is in use.
import React, { useState } from "react";
import { Pressable, Text, TextInput } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { fontSize, useThemeStyles } from "@/src/theme";
import { Button } from "@/src/ui";
import { AUTH_REDIRECT, authMessage, supabase } from "@/src/supabase";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { track } from "@/src/analytics";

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
      track("signup_completed");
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
        {"Enter the 6-digit code we sent to "}
        <Text style={styles.strong}>{email || "your inbox"}</Text>
        {reset ? " to choose a new password." : " to finish signing up."}
      </Text>
      <TextInput testID="check-email-code-input" value={code} onChangeText={t => setCode(t.replace(/\D/g, "").slice(0, 10))}
        style={[styles.input, { fontSize: fontSize.xxl, letterSpacing: 8, textAlign: "center", fontWeight: "800", minHeight: 60 }]}
        keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" autoFocus maxLength={10}
        placeholder="000000" placeholderTextColor={colors.borderStrong} returnKeyType="done" onSubmitEditing={verify}
        accessibilityLabel="6-digit code from the email" />
      {err && <Text style={styles.err} accessibilityRole="alert">{err}</Text>}
      {note && <Text style={styles.note}>{note}</Text>}
      <Button title={reset || confirmed ? "Continue" : "Confirm email"} size="lg" onPress={verify} loading={busy} style={styles.cta} testID="check-email-verify" />
      <Pressable testID="check-email-resend" accessibilityRole="button" onPress={resend} disabled={sending} style={styles.linkRow}>
        <Text style={[styles.link, styles.linkMuted]}>
          {sending ? "Sending…" : <>No code? Check spam, or <Text style={styles.link}>send a new one</Text></>}
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.linkRow} onPress={() => router.replace("/(auth)/login")}><Text style={styles.link}>Back to log in</Text></Pressable>
    </AuthScreen>
  );
}
