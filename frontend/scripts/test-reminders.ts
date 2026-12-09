// Run: node --test frontend/scripts/test-reminders.ts   (Node ≥ 22.6 strips types natively; no extra tooling)
// Regression for the "16 × Keep the streak alive" bug: one logical reminder ⇒ at most one pending notification, no
// matter how many times (or how concurrently) reminder setup runs; sign-out removes the old account's reminders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ReminderRequest, ReminderScheduler, PendingRequest } from "../src/reminder-plan.ts";
import {
  COPY, DEFAULT_TIMES, REMINDER_ID_PREFIX,
  applyReminderPlan, clearReminderPlan, isNomNomReminder, planReminders, reminderIdentifier,
} from "../src/reminder-plan.ts";

const root = new URL("..", import.meta.url).pathname;
const ALL = { breakfast: true, lunch: true, dinner: true, streak: true, hydration: true };
const tick = () => new Promise<void>(r => setImmediate(r));

/** In-memory UNUserNotificationCenter: keyed by identifier (same id ⇒ replace), async gaps between every call. */
function fakeCenter(seed: Array<PendingRequest & { title?: string }> = []) {
  const store = new Map<string, PendingRequest & { title?: string }>(seed.map(s => [s.identifier, s]));
  const log: string[] = [];
  const scheduler: ReminderScheduler = {
    pending: async () => { await tick(); return [...store.values()].map(p => ({ identifier: p.identifier, kind: p.kind })); },
    schedule: async (r: ReminderRequest) => { await tick(); log.push(`schedule:${r.identifier}`); store.set(r.identifier, { identifier: r.identifier, kind: r.kind, title: r.title }); },
    cancel: async id => { await tick(); log.push(`cancel:${id}`); store.delete(id); },
  };
  return { scheduler, store, log };
}

test("plan is deterministic: same prefs ⇒ identical identifiers, one per logical reminder", () => {
  const a = planReminders(ALL), b = planReminders(ALL);
  assert.deepEqual(a.map(r => r.identifier), b.map(r => r.identifier));
  assert.equal(new Set(a.map(r => r.identifier)).size, a.length);
  assert.equal(a.length, 4 + 4); // 3 meals + streak, 4 hydration
  assert.ok(a.every(r => r.identifier.startsWith(REMINDER_ID_PREFIX)));
  const streak = a.find(r => r.kind === "streak")!;
  assert.equal(streak.identifier, "nomnom.reminder.streak");
  assert.deepEqual(streak.trigger, { repeat: "daily", hour: 20, minute: 30 });
  assert.deepEqual({ title: streak.title, body: streak.body }, COPY.streak); // the copy seen on the phone
  assert.deepEqual(a.filter(r => r.kind === "hydration").map(r => r.identifier), [10, 13, 16, 19].map(h => reminderIdentifier("hydration", h)));
  assert.equal(planReminders({}).length, 0);
  // push-registered devices get meal/streak from the server; only local-only kinds remain
  assert.deepEqual(planReminders(ALL, {}, true).map(r => r.kind), ["hydration", "hydration", "hydration", "hydration"]);
  // custom time + legacy default times still exported for the UI
  assert.deepEqual(planReminders({ streak: true }, { streak: "21:15" })[0].trigger, { repeat: "daily", hour: 21, minute: 15 });
  assert.equal(DEFAULT_TIMES.streak, "20:30");
});

test("repeated setup (startup, foreground, login, re-render) leaves exactly one pending copy per reminder", async () => {
  const { scheduler, store } = fakeCenter();
  for (let i = 0; i < 16; i++) await applyReminderPlan(planReminders(ALL), scheduler);
  assert.equal(store.size, 8);
  assert.equal([...store.values()].filter(p => p.kind === "streak").length, 1);
});

test("16 concurrent syncs (the old cancel-all-then-schedule race) still end with one copy each", async () => {
  const { scheduler, store } = fakeCenter();
  await Promise.all(Array.from({ length: 16 }, () => applyReminderPlan(planReminders(ALL), scheduler)));
  assert.equal(store.size, 8);
  assert.equal([...store.values()].filter(p => p.kind === "streak").length, 1);
  // a toggle racing the startup sync: last call wins, no leftovers from the earlier plan
  const { scheduler: s2, store: st2 } = fakeCenter();
  await Promise.all([applyReminderPlan(planReminders(ALL), s2), applyReminderPlan(planReminders({ streak: true }), s2)]);
  assert.deepEqual([...st2.keys()], ["nomnom.reminder.streak"]);
});

test("legacy duplicates from the old implementation (random ids, our data.kind) are cancelled; unrelated requests survive", async () => {
  const legacy = Array.from({ length: 16 }, (_, i) => ({ identifier: `0F3A7B9C-${i}-RANDOM-UUID`, kind: "streak", title: COPY.streak.title }));
  const foreign = { identifier: "some.other.module.timer", kind: null, title: "Not ours" };
  const foreignKind = { identifier: "7F1E-UUID", kind: "calendar_event", title: "Not ours either" };
  const { scheduler, store, log } = fakeCenter([...legacy, foreign, foreignKind]);
  await applyReminderPlan(planReminders({ streak: true }), scheduler);
  assert.deepEqual([...store.keys()].sort(), ["7F1E-UUID", "nomnom.reminder.streak", "some.other.module.timer"]);
  assert.equal(log.filter(l => l.startsWith("cancel:")).length, 16);
  assert.equal(isNomNomReminder(foreign), false);
  assert.equal(isNomNomReminder(foreignKind), false);
  assert.equal(isNomNomReminder({ identifier: "x", kind: "hydration" }), true);
});

test("turning a reminder off removes only that reminder; turning it back on re-adds exactly one", async () => {
  const { scheduler, store } = fakeCenter();
  await applyReminderPlan(planReminders(ALL), scheduler);
  await applyReminderPlan(planReminders({ ...ALL, hydration: false }), scheduler);
  assert.equal(store.size, 4);
  assert.equal([...store.values()].some(p => p.kind === "hydration"), false);
  await applyReminderPlan(planReminders(ALL), scheduler);
  assert.equal(store.size, 8);
  // registering for push mid-session moves meal/streak to the server and cancels their local copies
  await applyReminderPlan(planReminders(ALL, {}, true), scheduler);
  assert.deepEqual([...new Set([...store.values()].map(p => p.kind))].sort(), ["hydration"]);
});

test("User A → sign-out → User B: none of A's reminders survive; sign-out leaves unrelated requests alone", async () => {
  const foreign = { identifier: "some.other.module.timer", kind: null };
  const { scheduler, store } = fakeCenter([foreign]);
  await applyReminderPlan(planReminders(ALL, { streak: "22:00" }), scheduler); // A: everything on, custom streak time
  assert.equal(store.size, 9);
  assert.equal(await clearReminderPlan(scheduler), 8); // sign-out / account deletion
  assert.deepEqual([...store.keys()], ["some.other.module.timer"]);
  await applyReminderPlan(planReminders({ hydration: true }), scheduler); // B: only hydration
  assert.deepEqual([...store.values()].filter(isNomNomReminder).map(p => p.kind), ["hydration", "hydration", "hydration", "hydration"]);
  // sign-out racing an in-flight sync is serialised: the clear runs after the sync and still wins
  const { scheduler: s2, store: st2 } = fakeCenter();
  const [, cleared] = await Promise.all([applyReminderPlan(planReminders(ALL), s2), clearReminderPlan(s2)]);
  assert.equal(cleared, 8);
  assert.equal(st2.size, 0);
});

test("app wiring: expo adapter schedules by identifier, sign-out clears reminders + push flag, never touches permission", () => {
  const reminders = readFileSync(root + "src/reminders.ts", "utf8");
  assert.match(reminders, /scheduleNotificationAsync\(\{ identifier: r\.identifier/);
  assert.doesNotMatch(reminders, /cancelAllScheduledNotificationsAsync/); // scoped cancel-all was the old, racy path
  assert.match(reminders, /dismissAllNotificationsAsync/); // delivered notifications of the old account go on sign-out only
  const auth = readFileSync(root + "src/auth-context.tsx", "utf8");
  const signOut = auth.slice(auth.indexOf("async function signOut"), auth.indexOf("async function refresh"));
  for (const call of ["api.unregisterPush()", "clearReminders()", "clearPushState()", "remindersSyncedFor.current = null"]) assert.ok(signOut.includes(call), call);
  assert.doesNotMatch(signOut, /requestPermissionsAsync|openSettings/);
  // the deferred startup sync must not schedule the previous account's reminders after a sign-out
  assert.match(auth, /if \(userRef\.current\?\.id === user\.id\) return syncReminders\(user\.notifications\)/);
  // nothing dismisses delivered notifications on foreground/app-state changes
  for (const f of ["src/auth-context.tsx", "app/_layout.tsx", "src/reminders.ts"]) {
    const src = readFileSync(root + f, "utf8");
    assert.equal(/AppState[\s\S]{0,200}dismiss/.test(src), false, f);
  }
});
