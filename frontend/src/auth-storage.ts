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
// True for this app session when the old version's login was found (and removed): the person updated from 1.0 and
// has to log in once more. The login screen then explains why.
export let upgradedFromLegacy = false;
export async function clearLegacyToken() {
  try {
    if (Platform.OS === "web") {
      if (globalThis.window?.localStorage.getItem(LEGACY_KEY)) upgradedFromLegacy = true;
      globalThis.window?.localStorage.removeItem(LEGACY_KEY);
    } else {
      if (await SecureStore.getItemAsync(LEGACY_KEY)) upgradedFromLegacy = true;
      await SecureStore.deleteItemAsync(LEGACY_KEY);
    }
  } catch {}
}
