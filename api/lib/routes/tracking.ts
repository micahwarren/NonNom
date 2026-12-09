// Water, weight, exercise, summaries, progress, weekly report, saved meals, Nom cosmetics, achievements,
// analytics, meal photos and dev tools (ported from routes_tracking.py; same paths, inputs and responses).
import {
  HttpError, MEALS, addDays, dayBounds, env, inferMeal, json, localToday, log, newId, nowUtc, oid,
  parseDay, pyInt, pyIso, pyRound, sql, toLocalDay,
} from "../core";
import { del, get, invalid, patch, post, qInt, v } from "../router";
import { aiJson } from "../ai";
import { aiFinish, aiStart } from "../aiUsage";
import { MET_TABLE, caloriesBurned, catalog, displayName, intensityFromPace, levelsOut, resolve } from "../exerciseMet";
import { reloadUser, type User } from "../auth";
import { isPremium } from "../aiUsage";
import { reactToLog } from "../buddyReactions";
import {
  CONSISTENCY_TOLERANCE_KCAL, COSMETICS, COSMETIC_BY_ID, SCORE_EXPLANATION, buildDaySummary, checkAchievements, cosmeticAvailable,
  effectiveStreak, equippedFor, exerciseAddsCalories, freezeStatus, isConsistentDay, targetHistory, targetsForDay, touchStreak, userTargets,
} from "../nutrition";
import { ACHIEVEMENTS, computeMetrics, progressFor } from "../achievements";
import { getObject } from "../storage";
import { foodOut, loggedAtFor } from "./food";

type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => typeof x === "object" && x !== null && !Array.isArray(x);

// --- water -------------------------------------------------------------------
post("/water", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const amount = v.num(b, "amount_ml", { int: true, min: 50, max: 2000 });
  const loggedDate = v.optStr(b, "logged_date") ?? null; // the day being viewed (YYYY-MM-DD)
  return reactToLog("water", u, tz, async () => {
    const now = loggedDate ? loggedAtFor(loggedDate, tz) : nowUtc();
    const id = newId(now);
    await sql()`insert into water_logs (id, user_id, amount_ml, logged_at) values (${id}, ${u.id}, ${amount}, ${now})`;
    const unlocked = await checkAchievements(u, tz);
    return { id, amount_ml: amount, logged_at: pyIso(now), unlocked };
  });
}, 201);

del("/water/:id", async ({ user, params, tz }) => {
  const u = await user();
  return reactToLog("water", u, tz, async () => {
    const r = await sql()`delete from water_logs where id = ${oid(params.id)} and user_id = ${u.id} returning id`;
    if (!r.length) throw new HttpError(404, "Not found");
    return { deleted: true };
  });
});

// Take water back off a day's total (e.g. an accidental extra cup). Newest entries go first; an entry larger than what's
// left to remove is shrunk rather than deleted, so the total drops by exactly the requested amount (or to 0). Deliberately
// quiet: no Nom reaction, it is an "oops" correction, not a log.
post("/water/remove", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const amount = v.num(b, "amount_ml", { int: true, min: 50, max: 2000 });
  const loggedDate = v.optStr(b, "logged_date") ?? null; // the day being viewed (YYYY-MM-DD); defaults to today
  if (loggedDate) loggedAtFor(loggedDate, tz); // same any-past-day-up-to-tomorrow rule as logging
  const day = loggedDate ? parseDay(loggedDate) : localToday(tz);
  const [start, end] = dayBounds(day, tz);
  return sql().begin(async db => {
    const logs = await db<Row[]>`select id, amount_ml from water_logs where user_id = ${u.id} and logged_at >= ${start} and logged_at < ${end}
      order by logged_at desc, id desc limit 200 for update`;
    let remaining = amount, removed = 0;
    for (const l of logs) {
      if (remaining <= 0) break;
      if (l.amount_ml <= remaining) {
        await db`delete from water_logs where id = ${l.id}`;
        removed += l.amount_ml; remaining -= l.amount_ml;
      } else {
        await db`update water_logs set amount_ml = amount_ml - ${remaining} where id = ${l.id}`;
        removed += remaining; remaining = 0;
      }
    }
    const total = logs.reduce((t, l) => t + Number(l.amount_ml), 0) - removed;
    return { removed_ml: removed, water_ml: total };
  });
});

get("/water", async ({ user, tz }) => {
  const u = await user();
  const [start, end] = dayBounds(localToday(tz), tz);
  const logs = await sql()<Row[]>`select id, amount_ml, logged_at from water_logs
    where user_id = ${u.id} and logged_at >= ${start} and logged_at < ${end} order by logged_at desc limit 100`;
  return logs.map(l => ({ id: l.id, amount_ml: l.amount_ml, logged_at: pyIso(l.logged_at) }));
});

// --- weight & exercise -------------------------------------------------------
post("/weight", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const weight = v.num(b, "weight_kg", { min: 30, max: 350 });
  const loggedDate = v.optStr(b, "logged_date");
  return reactToLog("weight", u, tz, async () => {
    const when = loggedAtFor(loggedDate, tz);
    const id = newId();
    const kg = pyRound(weight, 2);
    await sql()`insert into weight_logs (id, user_id, weight_kg, logged_at, source) values (${id}, ${u.id}, ${kg}, ${when}, 'manual')`;
    await sql()`update profiles set profile = coalesce(profile, '{}'::jsonb) || jsonb_build_object('weight_kg', ${kg}::float8) where id = ${u.id}`;
    return { id, weight_kg: weight, logged_at: pyIso(when) };
  });
}, 201);

del("/weight/:id", async ({ user, params, tz }) => {
  const u = await user();
  return reactToLog("weight", u, tz, async () => {
    const r = await sql()`delete from weight_logs where id = ${oid(params.id)} and user_id = ${u.id} returning id`;
    if (!r.length) throw new HttpError(404, "Not found");
    return { deleted: true };
  });
});

const EXERCISE_SYSTEM =
  "You interpret a short exercise description. Return ONLY JSON: " +
  `{"activity_key": one of ${pyJsonList(Object.keys(MET_TABLE))}, "intensity": string|null, "duration_min": number|null, ` +
  '"distance_km": number|null, "details": short string}. ' +
  "intensity must be one of the level keys for that activity when the text implies it (e.g. brisk, vigorous, game, competitive, " +
  "hatha, power) else null. Convert hours to minutes and miles to km. Never guess a duration that isn't stated or implied. " +
  "Never output calories.";

function pyJsonList(xs: string[]) { return "[" + xs.map(x => JSON.stringify(x)).join(", ") + "]"; }

/** Current profile weight, or null. A body weight is never assumed: MET estimates need the real one. */
function exerciseWeight(u: User): number | null {
  const w = (u.profile as Row | null)?.weight_kg;
  return w ? Number(w) : null;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const cp = (s: string, n: number) => Array.from(s).slice(0, n).join("");

export function exerciseOut(d: Row) {
  return {
    id: d.id, activity: d.activity, duration_min: d.duration_min, calories_burned: d.calories_burned ?? null,
    activity_key: d.activity_key ?? null, intensity: d.intensity ?? null, met: d.met ?? null, details: d.details ?? null,
    intensity_display: d.activity_key && d.intensity ? displayName(d.activity_key, d.intensity) : (d.intensity || null),
    source: d.source ?? "manual", user_corrected: Boolean(d.user_corrected),
    logged_at: d.logged_at instanceof Date ? pyIso(d.logged_at) : d.logged_at,
  };
}

// AI maps text to activity/intensity/duration; calories are computed here from MET × weight × hours.
post("/exercise/parse", async ({ user, body, tz }) => {
  const u = await user();
  const text = v.str(await body(), "text", { min: 3, max: 500 });
  const usageId = await aiStart(u, "exercise_parse", tz);
  let parsed: any;
  try {
    parsed = await aiJson(EXERCISE_SYSTEM, text, { model: "gpt-5.4-mini" });
  } catch (e) {
    log.error("exercise parse failed", e);
    await aiFinish(usageId, "error", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw new HttpError(503, "Couldn't understand that workout. Try 'walked 45 minutes' or pick an activity manually.");
  }
  if (!isObj(parsed)) parsed = {};
  const rawDur = parsed.duration_min, rawDist = parsed.distance_km;
  const duration = isNum(rawDur) && rawDur >= 1 && rawDur <= 600 ? pyRound(rawDur) : null;
  const distance = isNum(rawDist) && rawDist > 0 && rawDist < 500 ? rawDist : null;
  const act = String(parsed.activity_key || "other");
  const intensity = typeof parsed.intensity === "string" ? parsed.intensity : null;
  const paceLevel = distance && duration ? intensityFromPace(act, distance, duration) : null;
  const [key, lvl, met, label, assumed] = resolve(act, paceLevel || intensity);
  const weightKg = exerciseWeight(u);
  const assumptions: string[] = [];
  if (assumed) assumptions.push(`Intensity not stated — assumed ${displayName(key, lvl)} (${label}).`);
  if (paceLevel) assumptions.push(`Pace from your distance and time → ${label}.`);
  if (key === "other") assumptions.push("Activity not in our table — using a general effort value.");
  await aiFinish(usageId, "ok", { activity: key, has_duration: duration !== null });
  return {
    activity: MET_TABLE[key].name, activity_key: key, intensity: lvl, intensity_label: label, intensity_display: displayName(key, lvl), met,
    duration_min: duration, needs_duration: duration === null, needs_weight: weightKg === null, distance_km: distance,
    details: cp(String(parsed.details || ""), 200), weight_kg: weightKg,
    calories_burned: duration && weightKg ? caloriesBurned(met, weightKg, duration) : null,
    assumptions, method: "MET × body weight (kg) × hours — Compendium of Physical Activities",
    levels: levelsOut(key),
  };
});

// Deterministic re-estimate when the person changes duration/intensity on the confirm screen (no AI).
post("/exercise/estimate", async ({ user, body }) => {
  const u = await user();
  const b = await body();
  const activityKey = v.str(b, "activity_key", { max: 40 });
  const intensity = v.optStr(b, "intensity", { max: 30 }) ?? null;
  const duration = v.num(b, "duration_min", { int: true, min: 1, max: 600 });
  const [key, lvl, met, label] = resolve(activityKey, intensity);
  const weightKg = exerciseWeight(u);
  return {
    activity_key: key, intensity: lvl, intensity_label: label, intensity_display: displayName(key, lvl), met, weight_kg: weightKg,
    needs_weight: weightKg === null, calories_burned: weightKg ? caloriesBurned(met, weightKg, duration) : null,
  };
});

get("/exercise/catalog", async ({ user }) => {
  await user();
  return { activities: catalog() };
});

get("/exercise", async ({ user, query, tz }) => {
  const u = await user();
  const raw = query.get("date");
  const day = raw ? parseDay(raw) : localToday(tz);
  const [start, end] = dayBounds(day, tz);
  const docs = await sql()<Row[]>`select * from exercise_logs where user_id = ${u.id} and logged_at >= ${start} and logged_at < ${end}
    order by logged_at desc, id desc limit 100`;
  return { items: docs.map(exerciseOut), total_burned: docs.reduce((t, d) => t + Number(d.calories_burned ?? 0), 0) };
});

post("/exercise", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const fields = {
    activity: v.str(b, "activity", { min: 1, max: 60 }),
    duration_min: v.num(b, "duration_min", { int: true, min: 1, max: 600 }),
    // null = logged without a personalised estimate (no weight on file)
    calories_burned: v.optNum(b, "calories_burned", { int: true, min: 0, max: 5000 }) ?? null,
    activity_key: v.optStr(b, "activity_key", { max: 40 }) ?? null,
    intensity: v.optStr(b, "intensity", { max: 30 }) ?? null,
    met: v.optNum(b, "met", { min: 0.5, max: 25 }) ?? null,
    details: v.optStr(b, "details", { max: 200 }) ?? null,
    source: v.oneOf(b, "source", ["manual", "ai"] as const, "manual"),
    user_corrected: v.optBool(b, "user_corrected") ?? false,
  };
  const loggedDate = v.optStr(b, "logged_date") ?? null;
  if (loggedDate) loggedAtFor(loggedDate, tz);
  return reactToLog("exercise", u, tz, async () => {
    const now = loggedAtFor(loggedDate, tz);
    const doc = { id: newId(now), user_id: u.id, ...fields, logged_at: now };
    const db = sql();
    await db`insert into exercise_logs ${db(doc as never)}`;
    const unlocked = await checkAchievements(u, tz);
    return { ...exerciseOut(doc), unlocked };
  });
}, 201);

patch("/exercise/:log_id", async ({ user, params, body, tz }) => {
  const u = await user();
  const id = oid(params.log_id, "log id");
  const b = await body();
  const given: Row = Object.fromEntries(Object.entries({
    activity: v.optStr(b, "activity", { min: 1, max: 60 }),
    duration_min: v.optNum(b, "duration_min", { int: true, min: 1, max: 600 }),
    calories_burned: v.optNum(b, "calories_burned", { int: true, min: 0, max: 5000 }),
    intensity: v.optStr(b, "intensity", { max: 30 }),
    details: v.optStr(b, "details", { max: 200 }),
  }).filter(([, x]) => x != null));
  return reactToLog("exercise", u, tz, async () => {
    const db = sql();
    const [existing] = await db<Row[]>`select * from exercise_logs where id = ${id} and user_id = ${u.id}`;
    if (!existing) throw new HttpError(404, "Entry not found");
    if (!Object.keys(given).length) return exerciseOut(existing);
    const updates: Row = { ...given };
    // Duration/intensity changes re-derive calories from MET unless the person typed calories themselves.
    const weightKg = exerciseWeight(u);
    if (!("calories_burned" in updates) && ("duration_min" in updates || "intensity" in updates) && existing.activity_key && weightKg) {
      const [, lvl, met] = resolve(existing.activity_key, updates.intensity ?? existing.intensity);
      Object.assign(updates, { intensity: lvl, met, calories_burned: caloriesBurned(met, weightKg, updates.duration_min ?? existing.duration_min) });
    }
    if ("calories_burned" in given) updates.user_corrected = true;
    await db`update exercise_logs set ${db(updates as never)} where id = ${id}`;
    const [row] = await db<Row[]>`select * from exercise_logs where id = ${id}`;
    return exerciseOut(row);
  });
});

del("/exercise/:log_id", async ({ user, params, tz }) => {
  const u = await user();
  return reactToLog("exercise", u, tz, async () => {
    const r = await sql()`delete from exercise_logs where id = ${oid(params.log_id, "log id")} and user_id = ${u.id}`;
    if (!r.count) throw new HttpError(404, "Entry not found");
    return { deleted: true };
  });
});

// --- summaries ---------------------------------------------------------------
get("/summary/today", async ({ user, tz }) => {
  const u = await user();
  const s: Row = await buildDaySummary(u, localToday(tz), tz);
  s.streak_days = effectiveStreak(u, tz);
  s.streak_freeze = freezeStatus(u, tz);
  s.level = pyInt(Number(u.level || 1));
  s.leveled_today = u.last_level_up_day === localToday(tz);
  s.score_explanation = SCORE_EXPLANATION;
  return s;
});

get("/summary/history", async ({ user, query, tz }) => {
  const u = await user();
  const days = qInt(query, "days", 7, { min: 1, max: 30 });
  const today = localToday(tz);
  const out = [];
  for (let i = 0; i < days; i++) out.push(await buildDaySummary(u, addDays(today, -i), tz));
  return out;
});

type SeriesDay = { date: string; calories: number; protein_g: number; carbs_g: number; fat_g: number; water_ml: number; burned: number; entries: number; weight_kg: number | null };

/** Food/water/exercise/weight per local day for the last `days` days, in a few queries. */
async function dailySeries(user: User, days: number, tz: number): Promise<SeriesDay[]> {
  const today = localToday(tz);
  const first = addDays(today, -(days - 1));
  const [start] = dayBounds(first, tz);
  const byDay = new Map<string, SeriesDay>();
  for (let i = 0; i < days; i++) {
    const d = addDays(first, i);
    byDay.set(d, { date: d, calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, water_ml: 0, burned: 0, entries: 0, weight_kg: null });
  }
  const db = sql();
  for (const f of await db<Row[]>`select calories, protein_g, carbs_g, fat_g, logged_at from food_logs where user_id = ${user.id} and logged_at >= ${start} order by id`) {
    const d = byDay.get(toLocalDay(f.logged_at, tz));
    if (d) {
      d.calories += pyInt(f.calories ?? 0); d.protein_g += f.protein_g ?? 0;
      d.carbs_g += f.carbs_g ?? 0; d.fat_g += f.fat_g ?? 0; d.entries += 1;
    }
  }
  for (const w of await db<Row[]>`select amount_ml, logged_at from water_logs where user_id = ${user.id} and logged_at >= ${start} order by id`) {
    const d = byDay.get(toLocalDay(w.logged_at, tz));
    if (d) d.water_ml += pyInt(w.amount_ml ?? 0);
  }
  for (const e of await db<Row[]>`select calories_burned, logged_at from exercise_logs where user_id = ${user.id} and logged_at >= ${start} order by id`) {
    const d = byDay.get(toLocalDay(e.logged_at, tz));
    if (d) d.burned += pyInt(e.calories_burned ?? 0);
  }
  for (const wt of await db<Row[]>`select weight_kg, logged_at from weight_logs where user_id = ${user.id} and logged_at >= ${start} order by logged_at, id`) {
    const d = byDay.get(toLocalDay(wt.logged_at, tz));
    if (d) d.weight_kg = wt.weight_kg;
  }
  for (const d of byDay.values()) for (const k of ["protein_g", "carbs_g", "fat_g"] as const) d[k] = pyRound(d[k], 1);
  return [...byDay.values()];
}

const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

get("/progress", async ({ user, query, tz }) => {
  const u = await user();
  const range = qInt(query, "range", 7);
  const days = [7, 30, 90, 365].includes(range) ? range : 7;
  const series = await dailySeries(u, days, tz);
  const t = userTargets(u);
  const logged = series.filter(d => d.entries > 0);
  const n = logged.length;
  const avgCal = n ? pyRound(sumOf(logged.map(d => d.calories)) / n) : 0;
  const avgProtein = n ? pyRound(sumOf(logged.map(d => d.protein_g)) / n) : 0;
  const watered = series.filter(d => d.water_ml > 0);
  const avgWater = pyRound(sumOf(watered.map(d => d.water_ml)) / Math.max(1, watered.length));
  // A day counts against the goal that applied on that day (target history), within ±300 kcal.
  const goals = await targetHistory(u, tz);
  const adds = exerciseAddsCalories(u);
  const inRange = logged.filter(d => {
    const snap = targetsForDay(goals, d.date);
    return snap !== null && isConsistentDay(d.calories, d.burned, snap.targets.calories, snap.exercise_adds_calories ?? false);
  }).length;
  const knownDays = logged.filter(d => targetsForDay(goals, d.date) !== null).length;
  // Weight journey: starting weight (onboarding / first-ever log) -> latest log, plus the points inside the range.
  const prof: Row = u.profile || {};
  const [first] = await sql()<Row[]>`select weight_kg, logged_at from weight_logs where user_id = ${u.id} order by logged_at, id limit 1`;
  const [latest] = await sql()<Row[]>`select weight_kg from weight_logs where user_id = ${u.id} order by logged_at desc, id desc limit 1`;
  const startW = prof.start_weight_kg || (first ? first.weight_kg : prof.weight_kg ?? null);
  const endW = latest ? latest.weight_kg : prof.weight_kg ?? null;
  const history: Row[] = series.filter(d => d.weight_kg !== null).map(d => ({ date: d.date, weight_kg: d.weight_kg }));
  const startDate = first ? toLocalDay(first.logged_at, tz) : null;
  if (startW != null && (!history.length || ((!startDate || startDate <= history[0].date) && Math.abs(startW - history[0].weight_kg) > 0.01)))
    history.unshift({ date: startDate || series[0].date, weight_kg: startW, is_start: true });
  return {
    weight_history: history,
    range_days: days, series, targets: t,
    avg_calories: avgCal, avg_protein_g: avgProtein, protein_pct: n ? pyRound((100 * avgProtein) / Math.max(t.protein_g, 1)) : 0,
    avg_water_ml: avgWater, days_logged: n, days_in_range: inRange, days_with_known_goal: knownDays,
    consistency_tolerance_kcal: CONSISTENCY_TOLERANCE_KCAL, exercise_adds_calories: adds,
    consistency_note: `Consistent days are days you finish within ${CONSISTENCY_TOLERANCE_KCAL} calories of your goal` + (adds ? " (goal includes that day's exercise calories)." : "."),
    weight_start_kg: startW ?? null, weight_end_kg: endW ?? null,
    streak_days: effectiveStreak(u, tz), longest_streak: pyInt(Number(u.longest_streak ?? 0)),
    goal_weight_kg: prof.goal_weight_kg ?? null,
  };
});

// GET /reports/weekly was removed with the weekly report (Oct backend); no app version calls it.

// "What should I eat?" (POST /ai/feed-me) was removed from the app and the API.

// --- saved meals (favorite Feed Me suggestions, one-tap re-log) --------------
function savedOut(d: Row) {
  return {
    id: d.id, name: d.name, description: d.description ?? "", calories: d.calories,
    protein_g: d.protein_g, carbs_g: d.carbs_g, fat_g: d.fat_g, servings: d.servings ?? 1,
    ingredients: d.ingredients ?? [], recipe: d.recipe ?? [], times_logged: d.times_logged ?? 0,
    created_at: pyIso(d.created_at),
  };
}

get("/saved-meals", async ({ user }) => {
  const u = await user();
  const docs = await sql()<Row[]>`select * from saved_meals where user_id = ${u.id} order by created_at desc, id desc`;
  return { items: docs.map(savedOut) };
});

post("/saved-meals", async ({ user, body }) => {
  const u = await user();
  const b = await body();
  const name = v.str(b, "name", { min: 1, max: 80 });
  const description = v.str(b, "description", { default: "" });
  const calories = v.num(b, "calories", { int: true, min: 0, max: 5000 });
  const protein_g = v.num(b, "protein_g", { min: 0, max: 500 });
  const carbs_g = v.num(b, "carbs_g", { min: 0, max: 1000 });
  const fat_g = v.num(b, "fat_g", { min: 0, max: 500 });
  const servings = v.num(b, "servings", { int: true, default: 1 });
  const ingredientsIn = v.list(b, "ingredients", { default: [] });
  if (ingredientsIn.some(g => !isObj(g))) invalid("ingredients", "Input should be a valid dictionary");
  const recipe = v.list(b, "recipe", { default: [] });
  if (recipe.some(r => typeof r !== "string")) invalid("recipe", "Input should be a valid string");
  if (!isPremium(u)) {
    const [{ n }] = await sql()<{ n: number }[]>`select count(*)::int as n from saved_meals where user_id = ${u.id}`;
    if (n >= 100) throw new HttpError(400, "You can save up to 100 meals. Remove one to add another.");
  }
  const str = (x: unknown) => (x == null ? "" : String(x));
  const ingredients = (ingredientsIn as Row[]).map(g => ({ item: str(g.item ?? "").slice(0, 80), amount: str(g.amount ?? "").slice(0, 60) })).slice(0, 12);
  const now = nowUtc();
  const row = {
    id: newId(now), user_id: u.id, name, description, calories, protein_g, carbs_g, fat_g, servings,
    ingredients: json(ingredients), recipe: json(recipe), times_logged: 0, created_at: now,
  };
  const db = sql();
  const [saved] = await db<Row[]>`insert into saved_meals ${db(row as never)} returning *`;
  return savedOut(saved);
}, 201);

del("/saved-meals/:id", async ({ user, params }) => {
  const u = await user();
  const r = await sql()`delete from saved_meals where id = ${oid(params.id)} and user_id = ${u.id} returning id`;
  if (!r.length) throw new HttpError(404, "Saved meal not found");
  return { deleted: true };
});

post("/saved-meals/:id/log", async ({ user, params, body, tz }) => {
  const u = await user();
  const mealId = oid(params.id);
  const b = await body();
  const meal = v.optOneOf(b, "meal", MEALS);
  const loggedDate = v.optStr(b, "logged_date") ?? null; // the day being viewed (YYYY-MM-DD)
  if (loggedDate) parseDay(loggedDate);
  return reactToLog("food", u, tz, async () => {
    const db = sql();
    const [d] = await db<Row[]>`select * from saved_meals where id = ${mealId} and user_id = ${u.id}`;
    if (!d) throw new HttpError(404, "Saved meal not found");
    const now = nowUtc();
    const row = {
      id: newId(now), user_id: u.id, name: d.name, brand: null, meal: meal ?? inferMeal(tz, now), serving_label: "1 serving", quantity: 1,
      calories: d.calories, protein_g: d.protein_g, carbs_g: d.carbs_g, fat_g: d.fat_g, fiber_g: null, sugar_g: null, sodium_mg: null,
      source: "saved", data_source: "ai_estimate", barcode: null, provider: null, provider_id: null, image_path: null, scan_id: null,
      health_score: 5, logged_at: loggedDate ? loggedAtFor(loggedDate, tz) : now,
    };
    const [entry] = await db<Row[]>`insert into food_logs ${db(row as never)} returning *`;
    await db`update saved_meals set times_logged = times_logged + 1 where id = ${d.id}`;
    await touchStreak(u, tz);
    const unlocked = await checkAchievements(u, tz);
    return { entry: foodOut(entry, tz), unlocked };
  });
}, 201);

// --- Buddy cosmetics + achievements -----------------------------------------
const EQUIP_CATEGORIES = ["skin", "hat", "glasses", "accessory", "outfit", "background", "shape", "shoes", "effect"] as const;

get("/buddy/cosmetics", async ({ user, tz }) => {
  const u = await user();
  const owned: string[] = u.unlocked_cosmetics || [];
  // Achievement rewards carry their requirement and live progress (the same metrics the Achievements screen uses), so the
  // catalog can show "In Tune · 23 / 30 daily check-ins" without a second source of truth.
  const rewards = new Map(ACHIEVEMENTS.filter(a => a.reward).map(a => [a.reward!, a]));
  let metrics: Awaited<ReturnType<typeof computeMetrics>> | null = null;
  try { metrics = await computeMetrics(u, userTargets(u), tz); }
  catch (e) { log.warn("cosmetics: achievement progress failed", e); } // progress is decorative; never block the catalog
  const ach = (id: string) => {
    const a = rewards.get(id);
    if (!a) return null;
    return { id: a.id, name: a.name, requirement: a.description, ...(metrics ? { progress: progressFor(a, metrics) } : {}) };
  };
  const items = COSMETICS.filter(c => c.active)
    .sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : a.sort_order - b.sort_order))
    .map(c => ({ ...c, available: cosmeticAvailable(c, u), owned: owned.includes(c.id), achievement: ach(c.id) }));
  return { items, equipped: equippedFor(u), categories: ["shape", "skin", "hat", "glasses", "accessory", "outfit", "shoes", "background", "effect"] };
});

post("/buddy/equip", async ({ user, body }) => {
  const u = await user();
  const b = await body();
  const category = v.oneOf(b, "category", EQUIP_CATEGORIES);
  const cosmeticId = v.str(b, "cosmetic_id");
  const c = COSMETIC_BY_ID[cosmeticId];
  if (!c || c.category !== category) throw new HttpError(404, "Cosmetic not found");
  if (!cosmeticAvailable(c, u)) throw new HttpError(402, "This item is part of NomNom Premium");
  await sql()`update profiles set buddy = coalesce(buddy, '{}'::jsonb) || jsonb_build_object('equipped',
      coalesce(buddy->'equipped', '{}'::jsonb) || jsonb_build_object(${category}::text, ${cosmeticId}::text))
    where id = ${u.id}`;
  return { equipped: equippedFor(await reloadUser(u.id)) };
});

get("/achievements", async ({ user, tz }) => {
  const u = await user();
  await checkAchievements(u, tz);
  const fresh = await reloadUser(u.id);
  const metrics = await computeMetrics(fresh, userTargets(fresh), tz);
  const have = new Map<string, unknown>((fresh.achievements || []).map((a: Row) => [a.id, a.unlocked_at]));
  const out = ACHIEVEMENTS.map(a => {
    const reward = a.reward ? COSMETIC_BY_ID[a.reward] : undefined;
    const at = have.get(a.id);
    return {
      id: a.id, name: a.name, description: a.description, icon: a.icon, group: a.group, unlocked: have.has(a.id),
      unlocked_at: have.has(a.id) ? (at instanceof Date ? pyIso(at) : at) : null,
      reward_name: reward ? reward.name : null, progress: progressFor(a, metrics),
    };
  });
  return { achievements: out, unlocked_count: have.size, total: ACHIEVEMENTS.length };
});

// --- analytics (provider-agnostic sink) --------------------------------------
/** Approximate length of Python's json.dumps (", "/": " separators, non-ASCII escaped). */
function pyJsonLength(x: unknown): number {
  let n = 0;
  try {
    const s = JSON.stringify(x, (_k, val) => (typeof val === "bigint" ? String(val) : val)) ?? "null";
    for (const ch of s) n += ch === "," || ch === ":" ? 2 : ch.charCodeAt(0) > 127 ? 6 * (ch.length) : 1;
  } catch { return Infinity; }
  return n;
}

post("/analytics/events", async ({ user, body }) => {
  const u = await user();
  const events = v.list(await body(), "events", { max: 50 });
  if (events.some(e => !isObj(e))) invalid("events", "Input should be a valid dictionary");
  for (const e of events as Row[]) {
    const name = e.name;
    if (typeof name !== "string" || Array.from(name).length < 1 || Array.from(name).length > 64) invalid("events", "Value error, event name must be 1-64 characters");
    if (pyJsonLength(e) > 2048) invalid("events", "Value error, event payload too large");
  }
  const now = nowUtc();
  const rows = (events as Row[]).filter(e => e.name).map(e => ({
    id: newId(now), user_id: u.id, name: String(e.name).slice(0, 60),
    props: json(Object.fromEntries(Object.entries(isObj(e.props) ? e.props : {}).filter(([k]) => k !== "weight" && k !== "calories")
      .slice(0, 20).map(([k, x]) => [k.slice(0, 40), typeof x === "string" ? x.slice(0, 200) : typeof x === "number" || typeof x === "boolean" ? x : null]))),
    client_ts: e.ts == null ? null : typeof e.ts === "string" ? e.ts : JSON.stringify(e.ts),
    created_at: now,
  }));
  if (rows.length) {
    const db = sql();
    await db`insert into analytics_events ${db(rows as never)}`;
  }
  return { accepted: rows.length };
}, 202);

// --- files (meal photos; <Image> can't send headers, so ?token= is accepted here) ---
get("/files/*path", async ({ user, params }) => {
  const u = await user();
  const path = params.path;
  const [doc] = await sql()`select 1 from food_logs where image_path = ${path} and user_id = ${u.id} limit 1`;
  // Only well-formed photo paths ("<app>/uploads/<id>/<uuid>.jpg"): no "..", "?", "%" or other tricks reach storage.
  if (!/^[a-z0-9_-]+\/uploads\/[0-9a-f]{24}\/[0-9a-f-]{36}\.jpg$/.test(path)) throw new HttpError(404, "Not found");
  if (!doc && path.split("/")[2] !== u.id) throw new HttpError(404, "Not found");
  let obj;
  try { obj = await getObject(path); }
  catch { throw new HttpError(404, "Image not found"); }
  return new Response(obj.data as BodyInit, {
    status: 200,
    headers: { "Content-Type": obj.contentType, "Cache-Control": "private, max-age=86400", "Access-Control-Allow-Origin": "*" },
  });
});

// --- dev tools (preview only; enabled with ENABLE_DEV_TOOLS=true) -------------
post("/dev/advance-day", async ({ user, tz }) => {
  const u = await user();
  if (env("ENABLE_DEV_TOOLS").toLowerCase() !== "true") throw new HttpError(404, "Not found");
  const db = sql();
  // Simulates a day passing for THIS user only: shifts their logs, streak markers and posts back 24h.
  await db.begin(async tx => {
    for (const [table, field] of [["food_logs", "logged_at"], ["water_logs", "logged_at"], ["exercise_logs", "logged_at"], ["weight_logs", "logged_at"],
      ["ai_usage", "created_at"], ["social_posts", "created_at"], ["saved_meals", "created_at"]] as const)
      await tx`update ${tx(table)} set ${tx(field)} = ${tx(field)} - interval '1 day' where user_id = ${u.id}`;
    // Unique per shift so repeated advances never collide on the dedupe_key unique index.
    await tx`update social_posts set dedupe_key = dedupe_key || ${`:shifted-${nowUtc().getTime()}`} where user_id = ${u.id}`;
  });
  const back = (s: string | null | undefined) => (s ? addDays(s, -1) : s ?? null);
  const upd = { last_logged_day: back(u.last_logged_day), last_level_up_day: back(u.last_level_up_day), last_freeze_day: back(u.last_freeze_day) };
  await db`update profiles set ${db(upd as never)} where id = ${u.id}`;
  return { ok: true, today: localToday(tz), last_logged_day: upd.last_logged_day, streak_days: u.streak_days ?? 0, level: u.level ?? 1 };
});
