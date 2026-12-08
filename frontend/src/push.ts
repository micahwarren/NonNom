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

export async function registerForPush(userId: string): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const { status } = await Notifications.requestPermissionsAsync();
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
    return r.ok;
  } catch (e) {
    // Expo Go has no push capability; a dev/production build is required.
    console.warn("push registration skipped", e);
    return false;
  }
}

export async function pushRegistered() {
  return (await AsyncStorage.getItem(PUSH_REGISTERED_KEY)) === "1";
}
