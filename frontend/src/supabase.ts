// Supabase client for accounts (sign up, log in, email confirmation, password reset). Same setup as Buildly:
// the session lives in the iOS Keychain / Android Keystore (chunked, because SecureStore caps each value at ~2 KB),
// and the access token is sent to the NomNom API as `Authorization: Bearer <token>`.
import { AppState, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL as string | undefined;
const KEY = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) as string | undefined;
/** Deep link that email confirmation and password-reset links open (scheme "nomnom" from app.json). */
export const AUTH_REDIRECT = "nomnom://auth/callback";

const CHUNK = 1800;
const nativeStorage = {
  async getItem(key: string): Promise<string | null> {
    const count = await SecureStore.getItemAsync(`${key}.n`);
    if (count === null) return SecureStore.getItemAsync(key);
    const parts: string[] = [];
    for (let i = 0; i < Number(count); i++) {
      const part = await SecureStore.getItemAsync(`${key}.${i}`);
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join("");
  },
  async setItem(key: string, value: string) {
    await nativeStorage.removeItem(key);
    const parts = value.match(new RegExp(`[\\s\\S]{1,${CHUNK}}`, "g")) ?? [""];
    for (let i = 0; i < parts.length; i++) await SecureStore.setItemAsync(`${key}.${i}`, parts[i]);
    await SecureStore.setItemAsync(`${key}.n`, String(parts.length));
  },
  async removeItem(key: string) {
    const count = await SecureStore.getItemAsync(`${key}.n`);
    for (let i = 0; i < Number(count ?? 0); i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    await SecureStore.deleteItemAsync(`${key}.n`);
    await SecureStore.deleteItemAsync(key);
  },
};
const webStorage = {
  getItem: async (k: string) => globalThis.window?.localStorage.getItem(k) ?? null,
  setItem: async (k: string, v: string) => globalThis.window?.localStorage.setItem(k, v),
  removeItem: async (k: string) => globalThis.window?.localStorage.removeItem(k),
};

export const supabaseConfigured = !!(URL_ && KEY);
let client: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (!URL_ || !KEY) throw new Error("NomNom accounts aren't configured in this build (EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY).");
  if (!client) {
    client = createClient(URL_, KEY, {
      auth: {
        storage: Platform.OS === "web" ? webStorage : nativeStorage,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        flowType: "pkce",
      },
    });
    // Refresh tokens only while the app is in the foreground (Supabase's React Native guidance).
    if (Platform.OS !== "web") {
      AppState.addEventListener("change", state => {
        if (state === "active") client?.auth.startAutoRefresh();
        else client?.auth.stopAutoRefresh();
      });
    }
  }
  return client;
}

/** Current access token (refreshed automatically), or null when signed out. */
export async function accessToken(): Promise<string | null> {
  if (!supabaseConfigured) return null;
  const { data } = await supabase().auth.getSession();
  return data.session?.access_token ?? null;
}

/** Friendlier wording for common Supabase Auth errors. */
export function authMessage(error: unknown, fallback = "Something went wrong. Please try again."): string {
  const e = error as { message?: string; code?: string; status?: number };
  const code = e?.code ?? "";
  if (code === "invalid_credentials" || /invalid login credentials/i.test(e?.message ?? "")) return "That email and password don't match. Had NomNom before this update? Tap \"Forgot password?\" to set a new one; your history is still here.";
  if (code === "email_not_confirmed") return "Please confirm your email first. Check your inbox for the code.";
  if (code === "user_already_exists" || /already registered/i.test(e?.message ?? "")) return "An account with this email already exists";
  if (code === "weak_password") return e?.message || "Please choose a stronger password.";
  if (code === "over_email_send_rate_limit" || e?.status === 429) return "Too many attempts. Please wait a minute and try again.";
  if (/network|fetch/i.test(e?.message ?? "")) return "You appear to be offline. Check your connection and try again.";
  return e?.message || fallback;
}
