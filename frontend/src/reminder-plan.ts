// Pure reminder planning + idempotent apply. No React Native / Expo imports so it runs under `node --test`
// (frontend/scripts/test-reminders.ts). reminders.ts adapts this to expo-notifications.
//
// Every logical reminder has ONE deterministic identifier (nomnom.reminder.<kind>[.<hour>]). Scheduling with the same
// identifier replaces the pending request on iOS (UNUserNotificationCenter) and Android (expo-notifications store), so
// re-running setup can never add a second copy. Applies are serialised, so concurrent callers (startup sync + a toggle
// on the profile screen) cannot interleave cancel/schedule and leave duplicates behind.

export const REMINDER_ID_PREFIX = "nomnom.reminder.";
export const DEFAULT_TIMES: Record<string, string> = { breakfast: "08:00", lunch: "12:30", dinner: "18:30", streak: "20:30" };
export const HYDRATION_HOURS = [10, 13, 16, 19];
export const REMOTE_KINDS = ["breakfast", "lunch", "dinner", "streak"]; // the server sends these once the device is push-registered

export const COPY: Record<string, { title: string; body: string }> = {
  breakfast: { title: "Morning, from Buddy! 🌅", body: "Buddy is ready when you are. Want to log breakfast? 🥣" },
  lunch: { title: "Lunch time? 🥗", body: "A quick log keeps your day on track. Buddy's waiting! 😊" },
  dinner: { title: "Dinner check-in! 🍽️", body: "Log dinner and see what you have left for today! ✨" },
  hydration: { title: "Water break! 💧", body: "A glass of water now would make Buddy happy! 🥤" },
  streak: { title: "Keep the streak alive! 🔥", body: "One small log today keeps your streak going! 💪" },
};
export const REMINDER_KINDS = Object.keys(COPY);

export type ReminderTrigger =
  | { repeat: "daily"; hour: number; minute: number }
  | { repeat: "weekly"; weekday: number; hour: number; minute: number };
export type ReminderRequest = { identifier: string; kind: string; title: string; body: string; trigger: ReminderTrigger };
export type PendingRequest = { identifier: string; kind: string | null };

/** Minimal scheduler surface; `schedule` MUST replace a pending request that has the same identifier. */
export interface ReminderScheduler {
  pending(): Promise<PendingRequest[]>;
  schedule(request: ReminderRequest): Promise<void>;
  cancel(identifier: string): Promise<void>;
}

export function reminderIdentifier(kind: string, suffix?: string | number) {
  return `${REMINDER_ID_PREFIX}${kind}${suffix === undefined ? "" : `.${suffix}`}`;
}

export function parseTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  return { hour: isNaN(h) ? 8 : h, minute: isNaN(m) ? 0 : m };
}

/** Deterministic list of what should be pending for these prefs. Same input ⇒ same identifiers, every time. */
export function planReminders(prefs: Record<string, boolean>, times: Record<string, string> = {}, remote = false): ReminderRequest[] {
  const t = { ...DEFAULT_TIMES, ...times };
  const plan: ReminderRequest[] = [];
  for (const kind of REMOTE_KINDS) {
    if (prefs[kind] && !remote) plan.push({ identifier: reminderIdentifier(kind), kind, ...COPY[kind], trigger: { repeat: "daily", ...parseTime(t[kind]) } });
  }
  if (prefs.hydration) {
    for (const hour of HYDRATION_HOURS) plan.push({ identifier: reminderIdentifier("hydration", hour), kind: "hydration", ...COPY.hydration, trigger: { repeat: "daily", hour, minute: 0 } });
  }
  return plan;
}

/** Ours = deterministic id, or a legacy copy from the old implementation (random id but one of our `data.kind`s). */
export function isNomNomReminder(p: PendingRequest) {
  return p.identifier.startsWith(REMINDER_ID_PREFIX) || (p.kind != null && REMINDER_KINDS.includes(p.kind));
}

let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/** Make pending state equal the plan: cancel ours that are not wanted (incl. legacy duplicates), (re)schedule the rest. */
export function applyReminderPlan(plan: ReminderRequest[], scheduler: ReminderScheduler): Promise<number> {
  return exclusive(async () => {
    const wanted = new Set(plan.map(r => r.identifier));
    for (const p of await scheduler.pending()) {
      if (!wanted.has(p.identifier) && isNomNomReminder(p)) await scheduler.cancel(p.identifier);
    }
    for (const r of plan) await scheduler.schedule(r); // same identifier ⇒ replace, never a second copy
    return plan.length;
  });
}

/** Cancel every NomNom reminder (sign-out / account deletion). Unrelated pending requests are left alone. */
export function clearReminderPlan(scheduler: ReminderScheduler): Promise<number> {
  return exclusive(async () => {
    let n = 0;
    for (const p of await scheduler.pending()) {
      if (isNomNomReminder(p)) { await scheduler.cancel(p.identifier); n++; }
    }
    return n;
  });
}
