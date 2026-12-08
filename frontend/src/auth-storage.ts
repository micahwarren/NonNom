// The login session is owned by Supabase (see ./supabase.ts). These helpers keep the old call sites working:
// getToken() returns the current Supabase access token; clearToken() signs out on this device.
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { accessToken, supabase, supabaseConfigured } from "./supabase";

const LEGACY_KEY = "nomnom_token"; // token from the old Emergent backend; removed on first launch of this version

export async function getToken(): Promise<string | null> {
  return accessToken();
}
export async function clearToken() {
  if (supabaseConfigured) await supabase().auth.signOut({ scope: "local" }).catch(() => {});
}
export async function clearLegacyToken() {
  try {
    if (Platform.OS === "web") globalThis.window?.localStorage.removeItem(LEGACY_KEY);
    else await SecureStore.deleteItemAsync(LEGACY_KEY);
  } catch {}
}
