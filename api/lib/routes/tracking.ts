// Water, weight, exercise, summaries, progress, weekly report, Feed Me, saved meals, Buddy cosmetics, achievements,
// analytics, meal photos and dev tools (ported from routes_tracking.py; same paths, inputs and responses).
import {
  HttpError, MEALS, addDays, dayBounds, env, inferMeal, json, localNow, localToday, log, newId, nowUtc, oid,
  parseDay, pyInt, pyIso, pyRound, sql, toLocalDay,
} from "../core";
import { del, get, invalid, post, qInt, v } from "../router";
import { reloadUser, type User } from "../auth";
import { aiJson } from "../ai";
import { aiGate, aiRecord, isPremium } from "../aiUsage";
import { MealSuggestionError, cleanSuggestions } from "../mealSuggestions";
import { reactToLog } from "../buddyReactions";
import { pyFloatStr } from "../pyfmt";
import {
  ACHIEVEMENTS, COSMETICS, COSMETIC_BY_ID, SCORE_EXPLANATION, buildDaySummary, checkAchievements, cosmeticAvailable,
  effectiveStreak, equippedFor, freezeStatus, touchStreak, userTargets,
} from "../nutrition";
import { getObject } from "../storage";

type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => typeof x === "object" && x !== null && !Array.isArray(x);

// --- water -------------------------------------------------------------------
post("/water", async ({ user, body, tz }) => {
  const u = await user();
  const amount = v.num(await body(), "amount_ml", { int: true, min: 50, max: 2000 });
  return reactToLog("water", u, tz, async () => {
    const now = nowUtc();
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
    let when = nowUtc();
    if (loggedDate) {
      const d = parseDay(loggedDate);
      if (d !== localToday(tz)) when = new Date(dayBounds(d, tz)[0].getTime() + 12 * 3600_000);
    }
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

post("/exercise", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const fields = {
    activity: v.str(b, "activity", { min: 1, max: 60 }),
    duration_min: v.num(b, "duration_min", { int: true, min: 1, max: 600 }),
    calories_burned: v.num(b, "calories_burned", { int: true, min: 0, max: 5000 }),
  };
  return reactToLog("exercise", u, tz, async () => {
    const now = nowUtc();
    const id = newId(now);
    await sql()`insert into exercise_logs (id, user_id, activity, duration_min, calories_burned, logged_at)
      values (${id}, ${u.id}, ${fields.activity}, ${fields.duration_min}, ${fields.calories_burned}, ${now})`;
    return { id, ...fields, logged_at: pyIso(now) };
  });
}, 201);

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
  const inRange = logged.filter(d => Math.abs(d.calories - d.burned - t.calories) <= t.calories * 0.1).length;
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
    avg_water_ml: avgWater, days_logged: n, days_in_range: inRange,
    weight_start_kg: startW ?? null, weight_end_kg: endW ?? null,
    streak_days: effectiveStreak(u, tz), longest_streak: pyInt(Number(u.longest_streak ?? 0)),
    goal_weight_kg: prof.goal_weight_kg ?? null,
  };
});

type WeekStats = { days_logged: number; avg_calories: number; avg_protein: number; in_range: number; water_goal_days: number; protein_goal_days: number };

function reportHeadline(a: WeekStats): string {
  if (a.days_logged === 0) return "A quiet week";
  if (a.in_range >= 5 && a.protein_goal_days >= 4) return "A strong week";
  if (a.days_logged >= 5) return "Consistent effort";
  return "Building momentum";
}

get("/reports/weekly", async ({ user, query, tz }) => {
  const u = await user();
  const offset = qInt(query, "offset", 0, { min: 0, max: 12 });
  const series = await dailySeries(u, 14 + offset * 7, tz);
  const end = series.length - offset * 7;
  const thisW = series.slice(end - 7, end);
  const lastW = series.slice(end - 14, end - 7);
  const t = userTargets(u);
  const stats = (week: SeriesDay[]): WeekStats => {
    const logged = week.filter(d => d.entries);
    const n = logged.length;
    return {
      days_logged: n,
      avg_calories: n ? pyRound(sumOf(logged.map(d => d.calories)) / n) : 0,
      avg_protein: n ? pyRound(sumOf(logged.map(d => d.protein_g)) / n) : 0,
      in_range: logged.filter(d => Math.abs(d.calories - d.burned - t.calories) <= t.calories * 0.1).length,
      water_goal_days: week.filter(d => d.water_ml >= t.water_ml).length,
      protein_goal_days: logged.filter(d => d.protein_g >= t.protein_g).length,
    };
  };
  const a = stats(thisW);
  const b = stats(lastW);
  const insights: string[] = [];
  if (a.days_logged === 0) insights.push("No meals logged this week yet. Log a few days and Buddy will start spotting trends.");
  else {
    insights.push(`You stayed close to your calorie goal on ${a.in_range} of ${a.days_logged} logged days.`);
    if (b.days_logged) {
      const diff = a.avg_protein - b.avg_protein;
      if (Math.abs(diff) >= 5) insights.push(`You averaged ${Math.abs(diff)}g ${diff > 0 ? "more" : "less"} protein per day than last week.`);
      const cdiff = a.avg_calories - b.avg_calories;
      if (Math.abs(cdiff) >= 100) insights.push(`Average intake was ${Math.abs(cdiff)} kcal/day ${cdiff > 0 ? "higher" : "lower"} than the week before.`);
    }
    if (a.protein_goal_days >= 4) insights.push(`You hit your protein target ${a.protein_goal_days} times. That's consistency.`);
    if (a.water_goal_days) insights.push(`Water goal reached on ${a.water_goal_days} day${a.water_goal_days !== 1 ? "s" : ""}.`);
    else if (a.days_logged >= 3) insights.push("Hydration was the quiet spot this week. Small top-ups add up.");
    if (a.days_logged >= 6) insights.push(`${a.days_logged} days logged. Buddy noticed.`);
  }
  const weekStart = thisW.length ? thisW[0].date : localToday(tz);
  return {
    week_start: weekStart, week_end: thisW.length ? thisW[thisW.length - 1].date : weekStart,
    this_week: a, last_week: b, insights, headline: reportHeadline(a),
  };
});

// --- Feed Me (AI meal suggestions) -------------------------------------------
export const FEED_SYSTEM =
  "You are a practical nutrition assistant. Given what the user has left for today, suggest 3 realistic meals or snacks that fit. " +
  "Respond ONLY with JSON: {\"suggestions\": [{\"name\": str, \"description\": str (<=18 words), \"reason\": str (<=20 words, reference the remaining targets), " +
  "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number, \"servings\": int (usually 1), " +
  "\"ingredients\": [{\"item\": str (ingredient name ONLY, e.g. 'cooked chicken breast' — never repeat the amount here), \"amount\": str (exact measurement with units, e.g. '6 oz (170 g)', '1 cup (185 g)', '1 tbsp (15 ml)')}] (3-10 items), " +
  "\"recipe\": [str, str, ...] (3-6 short steps that reference the measured amounts)}]}. " +
  "Calories and macros must be consistent with the listed ingredient amounts (use USDA-typical values; 4 kcal/g protein & carbs, 9 kcal/g fat). " +
  "All four nutrition numbers are REQUIRED and are PER SERVING, never daily remaining values. Never return missing or all-zero meal macros. " +
  "Ingredient amounts describe the full recipe; divide totals by servings for per-serving nutrition. " +
  "Respect dietary preferences and allergies strictly. No medical claims.";

/** Python's max(0, x) printed with str(): 0 when x <= 0, else x as Python would print it. */
const pyMax0 = (x: number, isFloat: boolean) => (x > 0 ? (isFloat ? pyFloatStr(x) : String(x)) : "0");

post("/ai/feed-me", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const exclude = v.list(b, "exclude", { max: 12, default: [] });
  if (exclude.some(x => typeof x !== "string")) invalid("exclude", "Input should be a valid string");
  await aiGate(u, "meal_recommendation", tz);
  const s = await buildDaySummary(u, localToday(tz), tz);
  const t = s.targets;
  const left = {
    calories: pyRound(t.calories - s.calories_in + s.calories_burned, 1), protein_g: pyRound(t.protein_g - s.protein_g),
    carbs_g: pyRound(t.carbs_g - s.carbs_g), fat_g: pyRound(t.fat_g - s.fat_g),
  };
  const [start, end] = dayBounds(localToday(tz), tz);
  const eaten = (await sql()<Row[]>`select name from food_logs where user_id = ${u.id} and logged_at >= ${start} and logged_at < ${end} order by id limit 15`).map(f => f.name);
  const prof: Row = u.profile || {};
  const hour = localNow(tz).getUTCHours();
  const prompt =
    `Remaining today: ${pyMax0(left.calories, true)} kcal, ${pyMax0(left.protein_g, false)}g protein, ${pyMax0(left.carbs_g, false)}g carbs, ${pyMax0(left.fat_g, false)}g fat. ` +
    `Local time: ${hour}:00. Goal: ${prof.goal ?? "maintain"}. Diet: ${prof.diet || "no preference"}. ` +
    `Allergies: ${(prof.allergies || []).join(", ") || "none"}. Already eaten today: ${eaten.join(", ") || "nothing yet"}. ` +
    `Avoid suggesting: ${(exclude as string[]).join(", ") || "nothing"}. ` +
    (left.calories < 250 ? "Calories remaining are very low; suggest light snacks under 200 kcal." : "");
  let sugg;
  try {
    let parsed = await aiJson(FEED_SYSTEM, prompt, { model: "gpt-5.4-mini" });
    try {
      sugg = cleanSuggestions(parsed);
    } catch (bad) {
      if (!(bad instanceof MealSuggestionError || bad instanceof TypeError)) throw bad;
      log.warn("Invalid meal nutrition; requesting one corrected response:", (bad as Error).message);
      const correction = prompt + "\nYour previous response had invalid nutrition. Return corrected complete meals with all four per-serving nutrition numbers and measured ingredients. Previous response: " + JSON.stringify(parsed).slice(0, 10000);
      parsed = await aiJson(FEED_SYSTEM, correction, { model: "gpt-5.4-mini" });
      sugg = cleanSuggestions(parsed);
    }
  } catch (e) {
    log.error("feed-me failed", e);
    await aiRecord(u, "meal_recommendation", "error", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw new HttpError(502, "Buddy couldn't validate this meal's nutrition. Please try again. This attempt won't count toward your free limit.");
  }
  await aiRecord(u, "meal_recommendation", "ok", { n: sugg.length });
  return { remaining: left, suggestions: sugg, data_source: "ai_estimate", restaurants_available: false };
});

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

/** routes_food.food_out (kept here for /saved-meals/:id/log; same output as the food routes). */
function foodOut(d: Row, tz = 0) {
  const logged: Date | string = d.logged_at;
  let meal = d.meal;
  if (!(MEALS as readonly string[]).includes(meal)) {
    const h = logged instanceof Date ? (((logged.getUTCHours() - Math.floor(tz / 60)) % 24) + 24) % 24 : 12;
    meal = h < 10.5 ? "breakfast" : h < 14.5 ? "lunch" : h < 20 ? "dinner" : "snacks";
  }
  return {
    id: d.id, name: d.name, brand: d.brand ?? null, meal,
    serving_label: d.serving_label || "1 serving", quantity: d.quantity ?? 1,
    calories: pyRound(d.calories ?? 0), protein_g: pyRound(d.protein_g ?? 0, 1),
    carbs_g: pyRound(d.carbs_g ?? 0, 1), fat_g: pyRound(d.fat_g ?? 0, 1),
    fiber_g: d.fiber_g ?? null, sugar_g: d.sugar_g ?? null, sodium_mg: d.sodium_mg ?? null,
    source: d.source ?? "manual", data_source: d.data_source ?? "user",
    image_path: d.image_path ?? null, barcode: d.barcode ?? null,
    logged_at: logged instanceof Date ? pyIso(logged) : logged,
  };
}

post("/saved-meals/:id/log", async ({ user, params, body, tz }) => {
  const u = await user();
  const mealId = oid(params.id);
  const meal = v.optOneOf(await body(), "meal", MEALS);
  return reactToLog("food", u, tz, async () => {
    const db = sql();
    const [d] = await db<Row[]>`select * from saved_meals where id = ${mealId} and user_id = ${u.id}`;
    if (!d) throw new HttpError(404, "Saved meal not found");
    const now = nowUtc();
    const row = {
      id: newId(now), user_id: u.id, name: d.name, brand: null, meal: meal ?? inferMeal(tz, now), serving_label: "1 serving", quantity: 1,
      calories: d.calories, protein_g: d.protein_g, carbs_g: d.carbs_g, fat_g: d.fat_g, fiber_g: null, sugar_g: null, sodium_mg: null,
      source: "saved", data_source: "ai_estimate", barcode: null, provider: null, provider_id: null, image_path: null, scan_id: null,
      health_score: 5, logged_at: now,
    };
    const [entry] = await db<Row[]>`insert into food_logs ${db(row as never)} returning *`;
    await db`update saved_meals set times_logged = times_logged + 1 where id = ${d.id}`;
    await touchStreak(u, tz);
    const unlocked = await checkAchievements(u, tz);
    return { entry: foodOut(entry, tz), unlocked };
  });
}, 201);

// --- Buddy cosmetics + achievements -----------------------------------------
const EQUIP_CATEGORIES = ["skin", "hat", "glasses", "accessory", "outfit", "background", "shape", "shoes"] as const;

get("/buddy/cosmetics", async ({ user }) => {
  const u = await user();
  const owned: string[] = u.unlocked_cosmetics || [];
  const items = COSMETICS.filter(c => c.active)
    .sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : a.sort_order - b.sort_order))
    .map(c => ({ ...c, available: cosmeticAvailable(c, u), owned: owned.includes(c.id) }));
  return { items, equipped: equippedFor(u), categories: ["shape", "skin", "hat", "glasses", "accessory", "outfit", "shoes", "background"] };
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
  const have = new Map<string, unknown>((fresh.achievements || []).map((a: Row) => [a.id, a.unlocked_at]));
  const out = ACHIEVEMENTS.map(a => {
    const reward = a.reward ? COSMETIC_BY_ID[a.reward] : undefined;
    const at = have.get(a.id);
    return {
      ...a, unlocked: have.has(a.id),
      unlocked_at: have.has(a.id) ? (at instanceof Date ? pyIso(at) : at) : null,
      reward_name: reward ? reward.name : null,
    };
  });
  return { achievements: out, unlocked_count: have.size, total: ACHIEVEMENTS.length };
});

// --- analytics (provider-agnostic sink) --------------------------------------
post("/analytics/events", async ({ user, body }) => {
  const u = await user();
  const events = v.list(await body(), "events", { max: 50 });
  if (events.some(e => !isObj(e))) invalid("events", "Input should be a valid dictionary");
  const now = nowUtc();
  const rows = (events as Row[]).filter(e => e.name).map(e => ({
    id: newId(now), user_id: u.id, name: String(e.name).slice(0, 60),
    props: json(Object.fromEntries(Object.entries(isObj(e.props) ? e.props : {}).filter(([k]) => k !== "weight" && k !== "calories"))),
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
  if (!doc && !path.includes(`/uploads/${u.id}/`)) throw new HttpError(404, "Not found");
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
    await tx`update social_posts set dedupe_key = dedupe_key || ':shifted' where user_id = ${u.id}`;
  });
  const back = (s: string | null | undefined) => (s ? addDays(s, -1) : s ?? null);
  const upd = { last_logged_day: back(u.last_logged_day), last_level_up_day: back(u.last_level_up_day), last_freeze_day: back(u.last_freeze_day) };
  await db`update profiles set ${db(upd as never)} where id = ${u.id}`;
  return { ok: true, today: localToday(tz), last_logged_day: upd.last_logged_day, streak_days: u.streak_days ?? 0, level: u.level ?? 1 };
});
