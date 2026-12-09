// Gentle local reminders scheduled on-device from the user's notification preferences.
// No push credentials needed. Not supported on web; Android requires a dev build for full support.
import { Linking, Platform } from "react-native";
import * as Notifications from "expo-notifications";

import { pushRegistered } from "./push";
import { applyReminderPlan, clearReminderPlan, planReminders, ReminderRequest, ReminderScheduler } from "./reminder-plan";
export { DEFAULT_TIMES } from "./reminder-plan";
export type ReminderPrefs = Record<string, boolean>;

export const remindersSupported = Platform.OS !== "web";

if (remindersSupported) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}

export type PermissionResult = "granted" | "denied" | "blocked" | "unsupported";

/** Check first; request only after the user toggled a reminder on (clear intent). */
export async function ensureReminderPermission(): Promise<PermissionResult> {
  if (!remindersSupported) return "unsupported";
  const cur = await Notifications.getPermissionsAsync();
  if (cur.granted) return "granted";
  if (!cur.canAskAgain) return "blocked";
  const r = await Notifications.requestPermissionsAsync();
  if (r.granted) return "granted";
  return r.canAskAgain ? "denied" : "blocked";
}

export function openNotificationSettings() { Linking.openSettings(); }

function toExpoTrigger(t: ReminderRequest["trigger"]): Notifications.NotificationTriggerInput {
  if (t.repeat === "weekly") {
    return { type: Notifications.SchedulableTriggerInputTypes.WEEKLY, weekday: t.weekday, hour: t.hour, minute: t.minute, channelId: "reminders" } as Notifications.WeeklyTriggerInput;
  }
  return { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: t.hour, minute: t.minute, channelId: "reminders" } as Notifications.DailyTriggerInput;
}

const expoScheduler: ReminderScheduler = {
  pending: async () => (await Notifications.getAllScheduledNotificationsAsync()).map(r => ({ identifier: r.identifier, kind: (r.content.data as { kind?: string } | null)?.kind ?? null })),
  cancel: identifier => Notifications.cancelScheduledNotificationAsync(identifier),
  schedule: async r => {
    await Notifications.scheduleNotificationAsync({ identifier: r.identifier, content: { title: r.title, body: r.body, data: { kind: r.kind } }, trigger: toExpoTrigger(r.trigger) });
  },
};

/** Re-schedules everything from prefs. Idempotent: deterministic identifiers replace existing copies, stale/legacy ones are cancelled. */
export async function syncReminders(prefs: ReminderPrefs, times: Record<string, string> = {}) {
  if (!remindersSupported) return;
  const perm = await Notifications.getPermissionsAsync();
  if (!perm.granted) return;
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("reminders", { name: "Buddy reminders", importance: Notifications.AndroidImportance.DEFAULT });
  }
  // When the account is registered for remote push, meal + streak reminders come from the server (they can include what
  // you're low on); only hydration stays local.
  const remote = await pushRegistered();
  await applyReminderPlan(planReminders(prefs, times, remote), expoScheduler);
}

/** Sign-out / account deletion: cancel this account's pending reminders and drop its already-delivered notifications. */
export async function clearReminders() {
  if (!remindersSupported) return;
  await clearReminderPlan(expoScheduler);
  await Notifications.dismissAllNotificationsAsync().catch(() => {});
}
