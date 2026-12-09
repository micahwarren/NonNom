// Database-backed shared logic: day summaries, streaks + freezes, feed posts, achievements, AI allowance, scan refunds,
// Buddy reactions and the public user object. Uses its own fresh database (not tests/harness.ts, which loads every route module).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { setSqlForTests, newId, HttpError, addDays, weekKey } from "../lib/core";
import { reloadUser, type User } from "../lib/auth";
import { buildDaySummary, touchStreak, effectiveStreak, freezeStatus, emitPost, checkAchievements, setAchievementNotifier } from "../lib/nutrition";
import { aiGate, aiRecord, aiUsageToday } from "../lib/aiUsage";
import { claimPhotoScan, completeScanClaim, discardPhotoScan } from "../lib/scanCredits";
import { reactToLog } from "../lib/buddyReactions";
import { publicUser } from "../lib/publicUser";
import { ACHIEVEMENT_BY_ID } from "../lib/achievements";
/** Key order matters to clients that diff JSON; compare it as well as values. */
const keysOf = (o: unknown): unknown => (Array.isArray(o) ? o.map(keysOf) : o && typeof o === "object" ? Object.entries(o).map(([k, v]) => [k, keysOf(v)]) : o);
const same = (actual: unknown, expected: unknown) => assert.deepStrictEqual(keysOf(actual), keysOf(expected));

const BASE = process.env.TEST_DATABASE_URL || "postgresql://postgres@127.0.0.1:54329";
const NAME = "t_" + randomUUID().replace(/-/g, "").slice(0, 12);
let sql: postgres.Sql;

before(async () => {
  const admin = postgres(`${BASE}/postgres`, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${NAME}`);
  await admin.end();
  sql = postgres(`${BASE}/${NAME}`, { max: 4, onnotice: () => {}, prepare: false, transform: { undefined: null } });
  await sql.unsafe(`do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema auth; create table auth.users (id uuid primary key, email text);
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);`);
  await sql.unsafe(readFileSync(new URL("../../supabase/setup.sql", import.meta.url), "utf8"));
  await sql.unsafe(`alter table profiles drop constraint if exists profiles_auth_user_id_fkey`);
  setSqlForTests(sql as never);
});
after(async () => {
  setSqlForTests(null);
  await sql.end();
  const a = postgres(`${BASE}/postgres`, { max: 1, onnotice: () => {} });
  await a.unsafe(`drop database if exists ${NAME} with (force)`);
  await a.end();
});

async function makeUser(fields: Record<string, unknown> = {}): Promise<User> {
  const id = newId();
  await sql`insert into profiles ${sql({ id, email: `${id}@example.com`, name: "Test", username: `u${id.slice(-8)}`,
    targets: sql.json({ calories: 2000, protein_g: 150, carbs_g: 225, fat_g: 65, water_ml: 2500 }), ...fields } as never)}`;
  return reloadUser(id);
}
const food = (user: User, at: Date, f: Record<string, unknown>) =>
  sql`insert into food_logs ${sql({ id: newId(), user_id: user.id, name: "x", logged_at: at, ...f } as never)}`;

// Fixed clock: 2026-12-08 is a Tuesday. tz 300 = UTC-5 (X-TZ-Offset is minutes WEST of UTC).
const NOW = new Date("2026-12-08T20:00:00Z"); // 15:00 local at tz 300
const TZ = 300;

test("buildDaySummary: Python key order, float sums, local-day bounds, moods, hour", async () => {
  const u = await makeUser({ nom_name: "Biscuit" });
  await food(u, new Date("2026-12-08T05:30:00Z"), { calories: 0.1, protein_g: 0.2, carbs_g: 10, fat_g: 1, meal: "breakfast" }); // 00:30 local
  await food(u, new Date("2026-12-08T17:00:00Z"), { calories: 0.2, protein_g: 0.1, carbs_g: 5, fat_g: 2, meal: "lunch" });
  await food(u, new Date("2026-12-08T04:59:00Z"), { calories: 2500, meal: "dinner" }); // previous local day
  await sql`insert into water_logs (id, user_id, amount_ml, logged_at) values (${newId()}, ${u.id}, 500, ${NOW})`;
  await sql`insert into exercise_logs (id, user_id, activity, duration_min, calories_burned, logged_at) values (${newId()}, ${u.id}, 'run', 30, 250, ${NOW})`;
  await sql`insert into mood_checkins (id, user_id, date, states) values (${newId()}, ${u.id}, '2026-12-08', ${sql.json(["sore"])})`;
  const s = await buildDaySummary(u, "2026-12-08", TZ, NOW);
  assert.deepEqual(Object.keys(s), ["date", "calories_in", "calories_burned", "exercise_adds_calories", "exercise_adjustment",
    "base_calorie_goal", "adjusted_calorie_goal", "calories_remaining", "exercise_sessions", "protein_g", "carbs_g", "fat_g", "water_ml",
    "entries", "meals_logged", "targets", "nutrition_score", "day_label", "moods", "buddy", "nom"]);
  // Exercise is shown but doesn't raise the goal unless the person turned that on.
  assert.deepEqual([s.exercise_adds_calories, s.exercise_adjustment, s.exercise_sessions, s.adjusted_calorie_goal], [false, 0, 1, s.base_calorie_goal]);
  assert.equal(s.calories_in, 0.3); // round(0.1 + 0.2, 3)
  assert.equal(s.protein_g, 0.3);
  assert.equal(s.entries, 2);
  assert.equal(s.meals_logged, 2);
  assert.equal(s.calories_burned, 250);
  assert.equal(s.water_ml, 500);
  assert.deepEqual(s.moods, ["sore"]);
  assert.equal(s.nom.priority, "health_state");
  assert.ok(s.nom.accessories.includes("water_drop")); // 15:00 local, 20% of water goal
  assert.equal(s.buddy.nom, s.nom);
  const past = await buildDaySummary(u, "2026-12-07", TZ, NOW);
  assert.equal(past.calories_in, 2500);
  assert.equal(past.day_label, "Full & Sleepy");
});

test("touchStreak: consecutive day, single-day freeze once per ISO week, reset, Buddy level", async () => {
  const today = "2026-12-08";
  const u = await makeUser({ last_logged_day: addDays(today, -1), streak_days: 4, longest_streak: 4, level: 3 });
  await touchStreak(u, TZ, NOW);
  assert.equal(u.streak_days, 5);
  assert.equal(u.level, 4);
  assert.equal(u.last_level_up_day, today);
  await touchStreak(u, TZ, NOW); // same day: no change
  assert.equal((await reloadUser(u.id)).level, 4);

  const f = await makeUser({ last_logged_day: addDays(today, -2), streak_days: 6, longest_streak: 9 });
  assert.equal(effectiveStreak(f, TZ, NOW), 6);
  await touchStreak(f, TZ, NOW);
  const fr = await reloadUser(f.id);
  assert.equal(fr.streak_days, 7);
  assert.equal(fr.longest_streak, 9);
  assert.equal(fr.last_freeze_week, weekKey(today));
  assert.equal(fr.last_freeze_day, addDays(today, -1));
  assert.equal(fr.streak_freezes.length, 1);
  assert.equal(fr.streak_freezes[0].missed_day, addDays(today, -1));
  assert.equal(f.streak_freeze_applied, addDays(today, -1));
  assert.deepEqual(freezeStatus(fr, TZ, NOW), { available: false, used_on: addDays(today, -1), resets_in_days: 6, total_used: 1 });

  const used = await makeUser({ last_logged_day: addDays(today, -2), streak_days: 6, last_freeze_week: weekKey(today) });
  assert.equal(effectiveStreak(used, TZ, NOW), 0);
  await touchStreak(used, TZ, NOW);
  assert.equal((await reloadUser(used.id)).streak_days, 1);
  assert.equal(effectiveStreak(await makeUser(), TZ, NOW), 0);
});

test("emitPost: privacy-aware and deduped per day / meta key", async () => {
  const u = await makeUser({ privacy: sql.json({ show_streak: false }) });
  await emitPost(u, "protein_goal", "Hit my protein goal today", TZ, null, NOW);
  await emitPost(u, "protein_goal", "Hit my protein goal today", TZ, null, NOW);
  await emitPost(u, "streak", "Reached a 3-day logging streak", TZ, { key: "streak_3" }, NOW); // hidden by privacy
  await emitPost(u, "achievement", "Earned", TZ, { key: "first_meal" }, NOW);
  const rows = await sql`select kind, dedupe_key, meta, reactions from social_posts where user_id = ${u.id} order by id`;
  assert.deepEqual(rows.map(r => r.dedupe_key), [`${u.id}:protein_goal:2026-12-08`, `${u.id}:achievement:first_meal`]);
  assert.deepEqual(rows[1].reactions, []);
});

test("checkAchievements: unlocks, rewards cosmetics, posts, notifies, never twice", async () => {
  const sent: string[] = [];
  setAchievementNotifier(async (_u, pref, _t, msg, url, key) => void sent.push(`${pref}|${msg}|${url}|${key}`));
  const u = await makeUser({ streak_days: 7, unlocked_cosmetics: sql.json(["acc_headband"]) });
  await food(u, NOW, { calories: 2000, protein_g: 160, meal: "breakfast" });
  const got = await checkAchievements(u, TZ, NOW);
  // Catalog order (as in achievements.py), whole catalog entry + reward_name + unlocked_at.
  const ids = got.map(a => a.id);
  assert.deepEqual(ids.slice(0, 2), ["streak_3", "streak_7"]);
  assert.ok(ids.includes("first_meal") && ids.includes("protein_pro"));
  const s7 = got.find(a => a.id === "streak_7")!;
  assert.equal(s7.unlocked_at, "2026-12-08T20:00:00+00:00");
  assert.deepEqual(Object.keys(s7), ["id", "name", "description", "icon", "group", "metric", "threshold", "reward", "reward_name", "unlocked_at"]);
  const r = await reloadUser(u.id);
  assert.deepEqual(r.achievements.map((a: any) => a.id), ids);
  assert.deepEqual(r.unlocked_cosmetics, ["acc_headband"]); // reward already owned: not duplicated
  assert.equal(sent.length, ids.length);
  assert.ok(sent.includes(`achievements|First Meal — Logged your first meal! 🎉|/achievements|${u.id}:ach:first_meal`), sent.join("\n"));
  const kinds = (await sql`select kind from social_posts where user_id = ${u.id} order by id`).map(p => p.kind);
  assert.deepEqual(kinds, ["daily_goal", "protein_goal", "streak", ...ids.flatMap(i => ["achievement", ...(ACHIEVEMENT_BY_ID[i].reward ? ["cosmetic"] : [])])]);
  const cosmeticPost = (await sql`select text from social_posts where user_id = ${u.id} and kind = 'cosmetic'`)[0];
  assert.match(cosmeticPost.text, /for Nom$/);
  assert.deepEqual(await checkAchievements(r, TZ, NOW), []);
  assert.equal(sent.length, ids.length);
  setAchievementNotifier(async () => false);
});

test("aiGate / aiRecord / aiUsageToday: free daily limit by local day, premium bypass", async () => {
  const u = await makeUser();
  for (let i = 0; i < 2; i++) await aiRecord(u, "meal_recommendation", "ok", null, NOW);
  await aiRecord(u, "meal_recommendation", "failed", null, NOW); // failures don't count
  await aiRecord(u, "meal_recommendation", "ok", null, new Date("2026-12-08T04:00:00Z")); // yesterday locally
  await assert.rejects(aiGate(u, "meal_recommendation", TZ, NOW), (e: HttpError) =>
    e.status === 402 && e.detail === "You've used your 2 free meal recommendations for today. Premium removes daily usage limits.");
  await aiGate(u, "meal_photo_scan", TZ, NOW);
  await aiGate({ ...u, plan: "premium" }, "meal_recommendation", TZ, NOW);
  same(await aiUsageToday(u, TZ, NOW), {
    ai_log: { used: 0, limit: 3 }, meal_recommendation: { used: 2, limit: 2 }, exercise_parse: { used: 0, limit: 3 },
    meal_photo_scan: { used: 0, limit: 3 }, natural_language_parse: { used: 0, limit: 3 },
  });
  // Photo scans and typed meals share one "ai_log" pool; pooled types report the pool's numbers.
  await aiRecord(u, "meal_photo_scan", "ok", null, NOW);
  await aiRecord(u, "natural_language_parse", "ok", null, NOW);
  const pooled = await aiUsageToday(u, TZ, NOW);
  assert.deepEqual([pooled.ai_log, pooled.meal_photo_scan, pooled.natural_language_parse], [{ used: 2, limit: 3 }, { used: 2, limit: 3 }, { used: 2, limit: 3 }]);
  await aiRecord(u, "meal_photo_scan", "ok", null, NOW);
  await assert.rejects(aiGate(u, "natural_language_parse", TZ, NOW), (e: HttpError) => e.status === 402 &&
    e.detail === "Nom used today's 3 free AI logs. Search and barcode logging are always free — or go Premium for more AI logging.");
  assert.equal((await aiUsageToday({ ...u, plan: "premium" }, TZ, NOW)).meal_recommendation.limit, null);
});

test("scan credits: claim → complete, discard refunds once, mismatches rejected", async () => {
  const u = await makeUser();
  const meta = (p: string) => ({ image_path: p, refundable: true, scan_state: "unused" });
  const a = await aiRecord(u, "meal_photo_scan", "ok", meta("nomnom/uploads/a.jpg"));
  await assert.rejects(claimPhotoScan(u, a, "nomnom/uploads/other.jpg"), (e: HttpError) => e.status === 409 && e.detail === "This image does not match that scan");
  await assert.rejects(claimPhotoScan(u, "nope", null), (e: HttpError) => e.status === 400 && e.detail === "Invalid scan id");
  await assert.rejects(claimPhotoScan(u, newId(), null), (e: HttpError) => e.status === 404);
  assert.equal(await claimPhotoScan(u, null, null), null);
  const claim = await claimPhotoScan(u, a, "nomnom/uploads/a.jpg");
  assert.ok(claim && /^[0-9a-f]{32}$/.test(claim.token));
  await assert.rejects(claimPhotoScan(u, a, "nomnom/uploads/a.jpg"), (e: HttpError) => e.status === 409);
  await assert.rejects(discardPhotoScan(u, a), (e: HttpError) => e.status === 409);
  await completeScanClaim(claim, true);
  const [row] = await sql`select status, meta from ai_usage where id = ${a}`;
  assert.equal(row.meta.scan_state, "consumed");
  assert.ok(!("log_claim" in row.meta) && row.meta.used_at);
  assert.equal(await claimPhotoScan(u, null, "nomnom/uploads/a.jpg"), null); // re-log by image: no charge, no refund

  const b = await aiRecord(u, "meal_photo_scan", "ok", meta("nomnom/uploads/b.jpg"));
  const cb = await claimPhotoScan(u, null, "nomnom/uploads/b.jpg"); // inferred from image
  await completeScanClaim(cb, false); // nothing logged → back to unused
  assert.equal((await sql`select meta from ai_usage where id = ${b}`)[0].meta.scan_state, "unused");
  assert.equal(await discardPhotoScan(u, b), true);
  assert.equal(await discardPhotoScan(u, b), false);
  assert.equal((await sql`select status from ai_usage where id = ${b}`)[0].status, "refunded");
});

test("reactToLog wraps a mutation with before/after Buddy feedback", async () => {
  const u = await makeUser();
  const res = await reactToLog("water", u, 0, async () => {
    await sql`insert into water_logs (id, user_id, amount_ml) values (${newId()}, ${u.id}, 500)`;
    return { ok: true };
  });
  assert.equal(res.ok, true);
  assert.equal(res.buddy_reaction.direction, "improved");
  assert.equal(res.buddy_reaction.summary.water_ml, 500);
  assert.deepEqual(Object.keys(res.buddy_reaction), ["id", "date", "kind", "direction", "change", "message", "summary"]);
});

test("publicUser: same keys and order as routes_auth.public_user", async () => {
  const u = await makeUser({ plan: "free", buddy: sql.json({ equipped: { hat: "hat_crown", skin: "skin_peach" } }),
    achievements: sql.json([{ id: "first_meal", unlocked_at: "2026-12-01T10:00:00+00:00" }]), notifications: sql.json({ breakfast: true }) });
  const p = publicUser(u, 0);
  assert.deepEqual(Object.keys(p), ["id", "email", "name", "auth_providers", "has_password", "username", "plan", "nom_name", "premium_grace",
    "exercise_adds_calories", "legal", "onboarding_complete", "profile", "targets",
    "streak_days", "longest_streak", "buddy", "unlocked_cosmetics", "achievements", "notifications", "privacy", "targets_rationale", "macro_mode",
    "streak_freeze", "level", "leveled_today", "created_at"]);
  assert.equal(p.buddy.equipped.hat, "hat_none"); // premium item falls back for a free user
  assert.equal(p.buddy.equipped.skin, "skin_peach");
  assert.equal(p.notifications.breakfast, true);
  assert.equal(p.notifications.streak, true);
  assert.equal(p.macro_mode, "auto");
  assert.deepEqual([p.auth_providers, p.has_password, p.premium_grace, p.exercise_adds_calories], [[], true, false, false]);
  const apple = publicUser({ ...u, auth_providers: [{ provider: "apple", subject: "001.abc" }, { provider: "email" }], has_password: false }, 0);
  assert.deepEqual([apple.auth_providers, apple.has_password], [["apple"], false]);
  assert.equal(p.legal.update_required, true);
  assert.match(p.created_at!, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?\+00:00$/);
});
