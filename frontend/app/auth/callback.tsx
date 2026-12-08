// Email links open nomnom://auth/callback. Sign-up confirmations sign the user in (the account context loads
// their profile from onAuthStateChange); password-reset links (?next=reset) go on to choose a new password.
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AuthScreen, createAuthStyles } from "@/src/auth-ui";
import { useThemeStyles } from "@/src/theme";
import { supabase } from "@/src/supabase";

export default function AuthCallback() {
  const { colors, styles } = useThemeStyles(createAuthStyles);
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string; token_hash?: string; type?: string; next?: string; error_description?: string }>();
  const reset = params.next === "reset" || params.type === "recovery";
  const [error, setError] = useState("");
  const exchange = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let active = true;
    if (!exchange.current) exchange.current = (async () => {
      if (params.error_description) throw new Error(String(params.error_description));
      if (params.code) {
        const { error } = await supabase().auth.exchangeCodeForSession(String(params.code));
        if (error) throw error;
      } else if (params.token_hash) {
        const type = (reset ? "recovery" : params.type === "email_change" ? "email_change" : "email") as "recovery" | "email" | "email_change";
        const { error } = await supabase().auth.verifyOtp({ token_hash: String(params.token_hash), type });
        if (error) throw error;
      } else throw new Error("missing code");
    })();
    exchange.current
      .then(() => { if (active) router.replace(reset ? "/reset-password" : "/"); })
      .catch(() => {
        if (active) setError(reset
          ? "This reset link has expired or was opened on a different phone. Request a new link on this phone."
          : "This confirmation link has expired or was opened on a different phone. Log in, or sign up again on this phone to get a new link.");
      });
    return () => { active = false; };
  }, [params.code, params.token_hash]);

  return (
    <AuthScreen buddy={error ? "neutral" : "doing_well"}>
      <Text style={styles.title}>{error ? "Link didn't work" : "Checking your link…"}</Text>
      {error ? (
        <>
          <Text style={styles.subtitle} accessibilityRole="alert">{error}</Text>
          <Pressable style={({ pressed }) => [styles.cta, pressed && styles.pressed]} onPress={() => router.replace(reset ? "/(auth)/forgot-password" : "/(auth)/login")}>
            <Text style={styles.ctaText}>{reset ? "Request another link" : "Go to log in"}</Text>
          </Pressable>
        </>
      ) : <ActivityIndicator color={colors.brandPrimary} size="large" />}
    </AuthScreen>
  );
}
