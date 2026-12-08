// Push notifications through the Expo Push Service (ported from push.py, "expo" provider only).
// Device tokens live in push_tokens; the app re-registers on every open. A push failure never blocks the caller.
import { env, log, sql } from "./core";
import type { User } from "./auth";
import { setAchievementNotifier } from "./nutrition";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export const isExpoToken = (t: string | null | undefined): t is string =>
  !!t && (t.startsWith("ExponentPushToken[") || t.startsWith("ExpoPushToken["));

export async function sendPush(recipients: string[], data: { title: string; message: string; action_url?: string | null }): Promise<void> {
  if (!recipients.length) return;
  const tokens = await sql()<{ expo_token: string }[]>`select expo_token from push_tokens where user_id = any(${recipients}) and expo_token is not null`;
  const messages = tokens.map(t => ({
    to: t.expo_token, title: data.title, body: data.message, sound: "default",
    data: data.action_url ? { action_url: data.action_url } : {},
  }));
  const access = env("EXPO_ACCESS_TOKEN"); // only needed if "enhanced push security" is on in Expo
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    const r = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...(access ? { Authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify(chunk), signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`Expo push HTTP ${r.status}`);
    const tickets: any[] = (await r.json())?.data ?? [];
    for (let j = 0; j < chunk.length && j < tickets.length; j++) {
      const t = tickets[j];
      if (t?.status === "error" && t?.details?.error === "DeviceNotRegistered") await sql()`delete from push_tokens where expo_token = ${chunk[j].to}`;
    }
  }
}

/** Send to one user if they registered for push and the matching Notifications toggle is on. Never throws. */
export async function notify(user: User, pref: string, title: string, message: string, actionUrl?: string | null, _key?: string | null): Promise<boolean> {
  if (!user || !user.push_registered_at) return false;
  const prefs = user.notifications || {};
  if (pref && !(pref in prefs ? prefs[pref] : true)) return false;
  try {
    await sendPush([user.id], { title, message, ...(actionUrl ? { action_url: actionUrl } : {}) });
    return true;
  } catch (e) {
    log.warn("Push failed (non-blocking)", e);
    return false;
  }
}

export async function notifyUserId(userId: string, pref: string, title: string, message: string, actionUrl?: string | null, key?: string | null): Promise<boolean> {
  const [u] = await sql()<User[]>`select id, email, auth_user_id, notifications, push_registered_at, nom_name from profiles where id = ${userId}`;
  return notify(u as User, pref, title, message, actionUrl, key);
}

setAchievementNotifier(notify);
