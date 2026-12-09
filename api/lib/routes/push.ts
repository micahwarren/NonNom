// Device registration + the reminder job (ported from push.py). pg_cron calls POST /api/cron/reminders every 5 minutes.
import { timingSafeEqual } from "node:crypto";
import { HttpError, dayBounds, env, localNow, localToday, log, newId, nowUtc, pyInt, sql } from "../core";
import { del, post, v } from "../router";
import { retryPendingDeletions } from "../revenuecatErase";
import type { User } from "../auth";
import { nomNameOf, userTargets } from "../nutrition";
import { isExpoToken, notify } from "../push";

post("/register-push", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const userId = v.str(b, "user_id");
  const platform = v.str(b, "platform"); // "android" | "ios"
  const deviceToken = v.str(b, "device_token"); // native APNs/FCM token (older builds) or ExponentPushToken[...]
  const expoPushToken = v.optStr(b, "expo_push_token");
  if (userId !== u.id) throw new HttpError(403, "Token must be registered for the signed-in account");
  const expoToken = expoPushToken || (isExpoToken(deviceToken) ? deviceToken : null);
  const nativeToken = isExpoToken(deviceToken) ? null : deviceToken;
  const now = nowUtc();
  const db = sql();
  const [existing] = expoToken
    ? await db`select id from push_tokens where expo_token = ${expoToken}`
    : await db`select id from push_tokens where native_token = ${deviceToken} limit 1`;
  if (existing) {
    await db`update push_tokens set user_id = ${u.id}, platform = ${platform}, expo_token = ${expoToken},
      native_token = ${nativeToken}, updated_at = ${now} where id = ${existing.id}`;
  } else {
    await db`insert into push_tokens (id, user_id, platform, expo_token, native_token, created_at, updated_at)
      values (${newId(now)}, ${u.id}, ${platform}, ${expoToken}, ${nativeToken}, ${now}, ${now})
      on conflict (expo_token) do update set user_id = excluded.user_id, platform = excluded.platform,
        native_token = excluded.native_token, updated_at = excluded.updated_at`;
  }
  if (!expoToken) throw new HttpError(409, "This app version can't receive notifications from the new server. Please update NomNom.");
  // Remember that this account can receive push + its local timezone so reminders fire at the right local time.
  await db`update profiles set push_registered_at = ${now}, push_platform = ${platform}, tz_offset = ${tz} where id = ${u.id}`;
  return { status: "registered" };
}, 201);

// Sign-out: stop pushes for this account on this device.
post("/unregister-push", async ({ user, body }) => {
  const u = await user();
  const token = v.optStr(await body(), "expo_push_token");
  if (token) await sql()`delete from push_tokens where user_id = ${u.id} and expo_token = ${token}`;
  return { status: "unregistered" };
});

// Sign-out (Oct app): stop server-side reminders for this account until it registers again. Permission and preferences
// are untouched; the next sign-in calls POST /register-push and resumes. An optional expo_push_token also drops that device.
del("/register-push", async ({ user, body }) => {
  const u = await user();
  let token: string | undefined;
  try { const b = await body(); token = b && typeof b === "object" ? v.optStr(b, "expo_push_token") : undefined; }
  catch { token = undefined; } // DELETE usually has no body
  const db = sql();
  if (token) await db`delete from push_tokens where user_id = ${u.id} and expo_token = ${token}`;
  await db`update profiles set push_registered_at = null, push_platform = null where id = ${u.id}`;
  return { status: "unregistered" };
});

const MEAL_EMOJI: Record<string, string> = { breakfast: "🌅", lunch: "🥗", dinner: "🍽️" };

// --- scheduled reminders (meal / streak), local-time aware ------------------------------------
const MEAL_WINDOWS: [string, number, number][] = [["breakfast", 8, 0], ["lunch", 12, 30], ["dinner", 18, 30]];
const STREAK_WINDOW: [number, number] = [20, 30];

/** Dedupe: true the first time a (user, kind, day) push is attempted. */
async function once(user: User, kind: string, day: string): Promise<boolean> {
  const r = await sql()`insert into push_log (user_id, kind, day, created_at) values (${user.id}, ${kind}, ${day}, ${nowUtc()})
    on conflict do nothing returning user_id`;
  return r.length > 0;
}

async function remaining(user: User, tz: number) {
  const [start, end] = dayBounds(localToday(tz), tz);
  const foods = await sql()`select calories, protein_g, meal from food_logs where user_id = ${user.id} and logged_at >= ${start} and logged_at < ${end}`;
  const t = userTargets(user);
  let cal = 0, protein = 0;
  for (const f of foods) { cal += Number(f.calories || 0); protein += Number(f.protein_g || 0); }
  return { entries: foods.length, meals: new Set(foods.map(f => f.meal)), cal_left: t.calories - cal, protein_left: t.protein_g - protein };
}

export async function reminderTick(at: Date = nowUtc()) {
  const users = await sql()<User[]>`select * from profiles where push_registered_at is not null`;
  let sent = 0;
  for (const user of users) {
    try {
      const tz = pyInt(Number(user.tz_offset || 0));
      const now = localNow(tz, at);
      const hm = now.getUTCHours() * 60 + now.getUTCMinutes();
      const day = localToday(tz, at);
      const prefs = user.notifications || {};
      const name = nomNameOf(user);
      const inWindow = (h: number, m: number) => hm >= h * 60 + m && hm < h * 60 + m + 20;
      for (const [meal, h, m] of MEAL_WINDOWS) {
        if (prefs[meal] && inWindow(h, m)) {
          const r = await remaining(user, tz);
          if (!r.meals.has(meal) && (await once(user, `meal_${meal}`, day))) {
            const low = r.protein_left > 25 && r.entries ? ` You still have ${pyInt(r.protein_left)}g of protein to go!` : "";
            if (await notify(user, meal, `${name} says: time for ${meal}! ${MEAL_EMOJI[meal] ?? "🍽️"}`, `Log your ${meal} when you're ready!${low} 😋`, "/(tabs)/log", `${user.id}:${meal}:${day}`)) sent++;
          }
        }
      }
      if ((prefs.streak ?? true) && inWindow(...STREAK_WINDOW) && user.last_logged_day !== day && (await once(user, "streak", day))) {
        const streak = pyInt(Number(user.streak_days || 0));
        const body = streak ? `Log one thing to keep your ${streak}-day streak alive! 💪` : "Log one thing today and start a streak! ✨";
        if (await notify(user, "streak", `${name} is waiting! 🔥`, body, "/(tabs)", `${user.id}:streak:${day}`)) sent++;
      }
    } catch (e) {
      log.warn(`reminder for ${user.id} failed`, e);
    }
  }
  return { users: users.length, sent };
}

function sameSecret(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

post("/cron/reminders", async ({ req }) => {
  const secret = env("CRON_SECRET");
  if (!secret) throw new HttpError(503, "Cron not configured");
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!given || !sameSecret(given, secret)) throw new HttpError(401, "Unauthorized");
  const result = await reminderTick();
  // Account deletions whose RevenueCat erasure failed are retried here with backoff.
  let deletionRetries: unknown = null;
  try { deletionRetries = await retryPendingDeletions(); }
  catch (e) { log.warn("deletion retry sweep failed", e); }
  return { ok: true, ...result, deletion_retries: deletionRetries };
});
