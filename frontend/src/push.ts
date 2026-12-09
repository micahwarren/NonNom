// Push: permission → device tokens → backend (/api/register-push). Re-run on every app open because tokens rotate.
// Sends the native token (used by the old Emergent relay) plus an Expo push token when the build has an EAS project ID
// (used by the self-hosted backend, PUSH_PROVIDER=expo). Never blocks auth; denial simply means no remote pushes.
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { getAuthToken } from "./api";

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL as string;
export const PUSH_REGISTERED_KEY = "pushRegistered";
const EXPO_TOKEN_KEY = "expoPushToken";

// prompt: false only registers when permission was already given, so the iOS prompt isn't shown before onboarding.
export async function registerForPush(userId: string, { prompt = true }: { prompt?: boolean } = {}): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const { status } = prompt ? await Notifications.requestPermissionsAsync() : await Notifications.getPermissionsAsync();
    if (status !== "granted") { await AsyncStorage.removeItem(PUSH_REGISTERED_KEY); return false; }
    const tokenResp = await Notifications.getDevicePushTokenAsync();
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
    let expoPushToken: string | undefined;
    if (projectId) {
      try { expoPushToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data; } catch (e) { console.warn("expo push token unavailable", e); }
    }
    const token = await getAuthToken();
    const r = await fetch(`${BASE}/api/register-push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TZ-Offset": String(new Date().getTimezoneOffset()), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ user_id: userId, platform: Platform.OS, device_token: String(tokenResp.data), expo_push_token: expoPushToken }),
    });
    await AsyncStorage.setItem(PUSH_REGISTERED_KEY, r.ok ? "1" : "0");
    if (r.ok && expoPushToken) await AsyncStorage.setItem(EXPO_TOKEN_KEY, expoPushToken);
    return r.ok;
  } catch (e) {
    // Expo Go has no push capability; a dev/production build is required.
    console.warn("push registration skipped", e);
    return false;
  }
}

// Sign-out: tell the server to stop sending this account's pushes to this device. Call before the token is cleared.
export async function unregisterPush() {
  if (Platform.OS === "web") return;
  try {
    const expo_push_token = await AsyncStorage.getItem(EXPO_TOKEN_KEY);
    const token = await getAuthToken();
    if (expo_push_token && token) {
      await fetch(`${BASE}/api/unregister-push`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ expo_push_token }), signal: AbortSignal.timeout(5000),
      });
    }
  } catch { /* offline: the server drops the token when it next fails */ }
  await AsyncStorage.multiRemove([EXPO_TOKEN_KEY, PUSH_REGISTERED_KEY]).catch(() => {});
}

export async function pushRegistered() {
  return (await AsyncStorage.getItem(PUSH_REGISTERED_KEY)) === "1";
}

/** Sign-out: forget that this device was push-registered for the previous account (the next sign-in re-registers). */
export async function clearPushState() {
  await AsyncStorage.removeItem(PUSH_REGISTERED_KEY);
}
