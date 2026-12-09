// Deterministic nutrition logic: targets, nutrition score, Buddy state, streaks, achievements, cosmetics catalog.
// Ported from backend/nutrition.py. Catalog tables are generated from the Python source.
import { sql, json, newId, nowUtc, pyIso, pyRound, pyInt, dayBounds, localToday, localNow, addDays, weekKey, isoWeekday } from "./core";
import { DEFAULT_TARGETS, type User } from "./auth";
import { getNomState, type NomState } from "./nomState";
import { isPremium } from "./aiUsage";
import { pyFloatStr, pyG } from "./pyfmt";

export { DEFAULT_TARGETS };
export type Targets = { calories: number; protein_g: number; carbs_g: number; fat_g: number; water_ml: number };

// --- targets ---------------------------------------------------------------------
export const ACTIVITY_MULT: Record<string, number> = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9 };

/** Evidence-based daily targets (Mifflin-St Jeor, ISSN protein, IOM AMDR, EFSA water). Inputs metric. See nutrition.py for references. */
export function computeTargets(profile: Record<string, any>) {
  const w = Number(profile.weight_kg || 75);
  const h = Number(profile.height_cm || 170);
  const age = pyInt(Number(profile.age || 30));
  const sex = profile.sex || "unspecified";
  const goal = profile.goal || "maintain";
  const pace = Number(profile.pace_lb_per_week || 1.0);
  const actKey = profile.activity_level || "light";
  const act = ACTIVITY_MULT[actKey] ?? 1.375;

  const sexAdj = sex === "male" ? 5 : sex === "female" ? -161 : -78;
  const bmr = 10 * w + 6.25 * h - 5 * age + sexAdj;
  const tdee = bmr * act;
  const rationale = [
    `Base metabolism (Mifflin-St Jeor): about ${pyRound(bmr)} kcal/day.`,
    `With your activity level (×${pyFloatStr(act)}), you burn about ${pyRound(tdee)} kcal/day.`,
  ];
  let calories: number;
  if (goal === "lose") {
    const deficit = Math.min(500 * pace, 0.25 * tdee);
    calories = tdee - deficit;
    rationale.push(`A ${pyRound(deficit)} kcal/day deficit targets about ${pyFloatStr(pyRound(deficit / 500, 1))} lb/week (≈3,500 kcal per lb), capped at 25% of your burn.`);
  } else if (goal === "gain") {
    const surplus = 250 * Math.max(0.5, Math.min(pace, 1.0)) * 2;
    calories = tdee + surplus;
    rationale.push(`A ${pyRound(surplus)} kcal/day surplus supports gradual lean weight gain.`);
  } else {
    calories = tdee;
    rationale.push("Calories are set at maintenance so your weight stays steady.");
  }
  const floor = sex === "male" ? 1500 : 1200;
  if (calories < floor) rationale.push(`Raised to the ${floor} kcal safety floor recommended for unsupervised dieting.`);
  calories = pyRound(Math.max(floor, calories) / 10) * 10;

  // Protein: 0.85–1.0 g per POUND of desired body weight (goal weight when set, else current weight) — 1.0 g/lb when
  // active, 0.85 g/lb otherwise. Capped at 40% of calories so carbs/fat keep their minimums.
  const referenceKg = Number(profile.goal_weight_kg || w);
  const active = ["moderate", "active", "very_active"].includes(profile.activity_level);
  const proteinPerLb = active ? 1.0 : 0.85;
  const referenceLb = referenceKg * 2.20462;
  const protein_g = pyRound(Math.min(referenceLb * proteinPerLb, (calories * 0.4) / 4));
  rationale.push(`Protein: ${pyG(proteinPerLb)} g per lb of your ${profile.goal_weight_kg ? "goal" : "current"} body weight (${protein_g} g) to preserve and build lean mass.`);

  let fat_g = pyRound((calories * 0.3) / 9);
  let carbs_g = pyRound(Math.max(0, calories - protein_g * 4 - fat_g * 9) / 4);
  if (carbs_g < 130 && calories - protein_g * 4 - 130 * 4 >= calories * 0.2) {
    carbs_g = 130; // RDA minimum for carbohydrate
    fat_g = pyRound((calories - protein_g * 4 - carbs_g * 4) / 9);
  }
  rationale.push(`Fat: 30% of calories (${fat_g} g). Carbs: the remaining energy (${carbs_g} g), following the IOM acceptable macronutrient ranges.`);

  const fiber_g = pyRound((14 * calories) / 1000);
  const activeKey = actKey === "active" || actKey === "very_active";
  const baseWater = sex === "male" ? 2500 : sex === "female" ? 2000 : 2250;
  let water_ml = Math.max(baseWater, w * 35) + (activeKey ? 500 : 0);
  water_ml = pyRound(Math.min(4000, water_ml) / 250) * 250;
  rationale.push(`Water: ${pyG(water_ml / 1000, 2)} L/day based on EFSA adequate-intake guidance${activeKey ? " plus extra for your activity level" : ""}.`);
  return { calories, protein_g, carbs_g, fat_g, fiber_g, water_ml, rationale };
}

// --- calorie consistency (single definition used by Progress, achievements, feed posts) --------------------------
export const CONSISTENCY_TOLERANCE_KCAL = 300;

/** Default OFF: exercise is tracked without raising the food budget unless the user opts in (You → Settings). */
export const exerciseAddsCalories = (user: Record<string, any>) => user.exercise_adds_calories === true;

/** Applicable goal for a day: base goal, plus that day's estimated exercise burn only when the setting is on. */
export const calorieGoalForDay = (baseGoal: number, burned: number, adds: boolean) => baseGoal + (adds ? burned : 0);

/** A day counts when final intake is within ±300 kcal of the applicable goal (300 counts, 301 doesn't). */
export const isConsistentDay = (calIn: number, burned: number, baseGoal: number, adds: boolean) =>
  Math.abs(calIn - calorieGoalForDay(baseGoal, burned, adds)) <= CONSISTENCY_TOLERANCE_KCAL;

// --- target history: which goal actually applied to a past day ------------------------------------------------
export type TargetSnapshot = { effective_from: string; targets: Targets; exercise_adds_calories: boolean };

/** Upsert the snapshot of the goals in effect from today (user's local date) onward. */
export async function recordTargetHistory(user: Record<string, any>, tz: number, targets?: Record<string, number> | null, adds?: boolean | null, at: Date = nowUtc()) {
  const today = localToday(tz, at);
  const t = targets || userTargets(user);
  const a = adds ?? exerciseAddsCalories(user);
  await sql()`insert into target_history (id, user_id, effective_from, targets, exercise_adds_calories, created_at)
    values (${newId(at)}, ${user.id}, ${today}, ${json(t)}, ${a}, ${at})
    on conflict (user_id, effective_from) do update set targets = excluded.targets,
      exercise_adds_calories = excluded.exercise_adds_calories, created_at = excluded.created_at`;
}

/** Chronological snapshots. Users predating this feature get a first snapshot *today* (earlier days' goals are unknown,
 *  so goal-based history starts now instead of judging the past against today's targets). */
export async function targetHistory(user: Record<string, any>, tz: number, at: Date = nowUtc()): Promise<TargetSnapshot[]> {
  const read = () => sql()<TargetSnapshot[]>`select effective_from, targets, exercise_adds_calories from target_history
    where user_id = ${user.id} order by effective_from`;
  let rows = await read();
  if (!rows.length) {
    await recordTargetHistory(user, tz, null, null, at);
    rows = await read();
  }
  return rows;
}

/** Snapshot applicable to `day`, or null when the day predates known history. */
export function targetsForDay(history: TargetSnapshot[], day: string): TargetSnapshot | null {
  let match: TargetSnapshot | null = null;
  for (const row of history) {
    if (row.effective_from <= day) match = row;
    else break;
  }
  return match;
}

export function userTargets(user: Record<string, any>): Targets {
  const t = user.targets || {};
  const int = (v: unknown) => pyInt(Number(v));
  return {
    calories: int(t.calories || user.daily_calorie_goal || DEFAULT_TARGETS.calories),
    protein_g: int(t.protein_g || DEFAULT_TARGETS.protein_g),
    carbs_g: int(t.carbs_g || DEFAULT_TARGETS.carbs_g),
    fat_g: int(t.fat_g || DEFAULT_TARGETS.fat_g),
    water_ml: int(t.water_ml || user.daily_water_goal_ml || DEFAULT_TARGETS.water_ml),
  };
}

// --- nutrition score -------------------------------------------------------------
export function nutritionScore(calIn: number, calBurned: number, protein: number, waterMl: number, entries: number, t: Targets): number {
  if (entries === 0) return 0;
  const net = calIn - calBurned;
  const off = Math.abs(net - t.calories) / Math.max(t.calories, 1);
  const calPts = 40 * Math.max(0.0, Math.min(1.0, 1 - Math.max(0.0, off - 0.1) / 0.2));
  const proteinPts = 30 * Math.min(1.0, protein / Math.max(t.protein_g, 1));
  const waterPts = 20 * Math.min(1.0, waterMl / Math.max(t.water_ml, 1));
  const logPts = entries >= 3 ? 10 : entries * 3;
  return pyRound(calPts + proteinPts + waterPts + logPts);
}

// --- Buddy state -----------------------------------------------------------------
export const BUDDY_STATES = ["neutral", "doing_well", "excellent", "tired", "celebrating", "needs_hydration", "needs_protein", "full"] as const;

export const nomNameOf = (user: Record<string, any>) => String(user.nom_name || "Nom").trim() || "Nom";

export type DaySummary = {
  date: string; calories_in: number; calories_burned: number; exercise_adds_calories: boolean; exercise_adjustment: number;
  base_calorie_goal: number; adjusted_calorie_goal: number; calories_remaining: number; exercise_sessions: number; protein_g: number; carbs_g: number; fat_g: number;
  water_ml: number; entries: number; meals_logged: number; targets: Targets; nutrition_score: number;
  day_label: string; moods: string[]; buddy: BuddyState; nom: NomState;
};
export type BuddyState = { state: string; headline: string | null; message: string | null; nom: NomState };

/** Thin wrapper over the Nom State Engine; keeps the legacy `state` field for older clients. */
export function buddyState(summary: Pick<DaySummary, "calories_in" | "protein_g" | "carbs_g" | "fat_g" | "water_ml" | "entries" | "exercise_adjustment" | "nutrition_score">,
  t: Targets, hour: number, moods: string[] | null = null, nomName = "Nom"): BuddyState {
  const nom = getNomState({
    moods: moods ?? [], calories_consumed: summary.calories_in, calorie_goal: t.calories,
    protein_consumed: summary.protein_g, protein_goal: t.protein_g, carbs_consumed: summary.carbs_g, carbs_goal: t.carbs_g,
    fat_consumed: summary.fat_g, fat_goal: t.fat_g, water_consumed: summary.water_ml, water_goal: t.water_ml,
    entries: summary.entries, hour, calories_burned: summary.exercise_adjustment, nutrition_score: summary.nutrition_score, nom_name: nomName,
  });
  return { state: nom.legacyState, headline: nom.headline, message: nom.message, nom };
}

export async function moodsForDay(user: { id: string }, day: string): Promise<string[]> {
  const [row] = await sql()<{ states: string[] | null }[]>`select states from mood_checkins where user_id = ${user.id} and date = ${day}`;
  return row ? [...(row.states ?? [])] : [];
}

export function dayLabel(summary: { entries: number; calories_in: number; nutrition_score: number; exercise_adjustment?: number }, t: Targets): string {
  if (summary.entries === 0) return "No entries";
  const over = Math.max(0.0, summary.calories_in - (summary.exercise_adjustment ?? 0)) - t.calories;
  if (over >= Math.max(225.0, t.calories * 0.12)) return "Full & Sleepy";
  if (over >= Math.max(100.0, t.calories * 0.05)) return "A Little Full";
  const s = summary.nutrition_score;
  if (s >= 80) return "Nailed It";
  if (s >= 60) return "Solid Day";
  if (s >= 40) return "Almost There";
  return "Getting Started";
}

// --- day summary -----------------------------------------------------------------
/** Sums in insertion (id) order with JS floats, exactly like Python's sum() over the Mongo cursor. */
export async function buildDaySummary(user: User, day: string, tz: number, at: Date = nowUtc()): Promise<DaySummary> {
  const db = sql();
  const [start, end] = dayBounds(day, tz);
  const foods = await db<{ calories: number; protein_g: number; carbs_g: number; fat_g: number; meal: string | null }[]>`
    select calories, protein_g, carbs_g, fat_g, meal from food_logs
    where user_id = ${user.id} and logged_at >= ${start} and logged_at < ${end} order by id`;
  const waters = await db<{ amount_ml: number }[]>`
    select amount_ml from water_logs where user_id = ${user.id} and logged_at >= ${start} and logged_at < ${end} order by id`;
  const exercises = await db<{ calories_burned: number | null }[]>`
    select calories_burned from exercise_logs where user_id = ${user.id} and logged_at >= ${start} and logged_at < ${end} order by id`;
  const t = userTargets(user);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + (Number(b) || 0), 0);

  const calIn = pyRound(sum(foods.map(f => f.calories)), 3);
  const protein = pyRound(sum(foods.map(f => f.protein_g)), 3);
  const carbs = pyRound(sum(foods.map(f => f.carbs_g)), 3);
  const fat = pyRound(sum(foods.map(f => f.fat_g)), 3);
  const calOut = pyInt(sum(exercises.map(e => e.calories_burned ?? 0)));
  const adds = exerciseAddsCalories(user);
  const adjustment = adds ? calOut : 0;
  const waterMl = pyInt(sum(waters.map(w => w.amount_ml)));
  const score = nutritionScore(calIn, adjustment, protein, waterMl, foods.length, t);
  const base = {
    date: day, calories_in: calIn, calories_burned: calOut,
    // Transparent budget: base goal -> + exercise (only if enabled) -> adjusted goal -> remaining.
    exercise_adds_calories: adds, exercise_adjustment: adjustment, base_calorie_goal: t.calories,
    adjusted_calorie_goal: t.calories + adjustment, calories_remaining: pyRound(t.calories + adjustment - calIn),
    exercise_sessions: exercises.length, protein_g: protein, carbs_g: carbs, fat_g: fat,
    water_ml: waterMl, entries: foods.length, meals_logged: new Set(foods.map(f => f.meal).filter(Boolean)).size,
    targets: t, nutrition_score: score,
  };
  const label = dayLabel(base, t);
  const moods = await moodsForDay(user, day);
  const hour = day === localToday(tz, at) ? localNow(tz, at).getUTCHours() : 23;
  const buddy = buddyState(base, t, hour, moods, nomNameOf(user));
  return { ...base, day_label: label, moods, buddy, nom: buddy.nom };
}

// --- streaks (logging streak) + weekly Streak Freeze -----------------------------
/** One freeze per ISO week; it auto-applies when exactly one day was missed. */
export const freezeAvailable = (user: Record<string, any>, tz: number, at: Date = nowUtc()) => user.last_freeze_week !== weekKey(localToday(tz, at));

export function freezeStatus(user: Record<string, any>, tz: number, at: Date = nowUtc()) {
  const daysLeft = 7 - isoWeekday(localToday(tz, at));
  return {
    available: freezeAvailable(user, tz, at), used_on: user.last_freeze_day ?? null, resets_in_days: daysLeft + 1,
    total_used: (user.streak_freezes || []).length,
  };
}

/** Called on every log: extends the streak, applies a freeze for a single missed day, levels Buddy up once per day. Mutates and returns user. */
export async function touchStreak(user: User, tz: number, at: Date = nowUtc()): Promise<User> {
  const today = localToday(tz, at);
  const last = user.last_logged_day;
  if (last === today) return user;
  const yesterday = addDays(today, -1);
  const twoAgo = addDays(today, -2);
  const updates: Record<string, any> = {};
  let freeze: { missed_day: string; used_at: string | null } | null = null;
  let streak: number;
  if (last === yesterday) streak = (user.streak_days ?? 0) + 1;
  else if (last === twoAgo && (user.streak_days ?? 0) > 0 && freezeAvailable(user, tz, at)) {
    streak = (user.streak_days ?? 0) + 1; // freeze protected the missed day
    updates.last_freeze_week = weekKey(today);
    updates.last_freeze_day = yesterday;
    freeze = { missed_day: yesterday, used_at: pyIso(at) };
  } else streak = 1;
  const longest = Math.max(user.longest_streak ?? 0, streak);
  updates.level = pyInt(Number(user.level || 1)) + 1; // Buddy levels up once per logged day
  updates.last_level_up_day = today;
  const set = { streak_days: streak, longest_streak: longest, last_logged_day: today, ...updates };
  const db = sql();
  if (freeze) await db`update profiles set ${db(set as never)}, streak_freezes = coalesce(streak_freezes, '[]'::jsonb) || ${json([freeze])} where id = ${user.id}`;
  else await db`update profiles set ${db(set as never)} where id = ${user.id}`;
  Object.assign(user, set);
  if (freeze) {
    user.streak_freezes = [...(user.streak_freezes || []), freeze];
    user.streak_freeze_applied = yesterday;
  }
  return user;
}

/** Streak counts if user logged today/yesterday, or 2 days ago with a freeze still available (it will protect the gap). */
export function effectiveStreak(user: Record<string, any>, tz: number, at: Date = nowUtc()): number {
  const last = user.last_logged_day;
  if (!last) return 0;
  const today = localToday(tz, at);
  if (last === today || last === addDays(today, -1)) return pyInt(Number(user.streak_days ?? 0));
  if (last === addDays(today, -2) && freezeAvailable(user, tz, at)) return pyInt(Number(user.streak_days ?? 0));
  return 0;
}

// --- social posts (privacy-aware, deduped per day) -------------------------------
export const POST_PRIVACY: Record<string, string> = {
  daily_goal: "show_nutrition_achievements", protein_goal: "show_nutrition_achievements",
  hydration_goal: "show_hydration_achievements", streak: "show_streak",
  achievement: "show_achievements", cosmetic: "show_cosmetics",
};

export async function emitPost(user: User, kind: string, text: string, tz: number, meta: Record<string, any> | null = null, at: Date = nowUtc()) {
  const privacy = user.privacy || {};
  const pkey = POST_PRIVACY[kind] ?? "";
  if (!(pkey in privacy ? privacy[pkey] : true)) return;
  const key = `${user.id}:${kind}:${meta && meta.key ? meta.key : localToday(tz, at)}`;
  await sql()`insert into social_posts (id, user_id, kind, text, meta, dedupe_key, reactions, created_at)
    values (${newId(at)}, ${user.id}, ${kind}, ${text}, ${json(meta || {})}, ${key}, '[]'::jsonb, ${at})
    on conflict (dedupe_key) do nothing`;
}

// --- achievements (catalog + metrics live in achievements.ts) ------------------------------------------------
/** push.notify(user, pref, title, message, actionUrl, key). The push module registers itself with setAchievementNotifier. */
export type Notifier = (user: User, pref: string, title: string, message: string, actionUrl?: string | null, key?: string | null) => Promise<unknown>;
let notifier: Notifier = async () => false;
export function setAchievementNotifier(fn: Notifier) {
  notifier = fn;
}

/** Evaluate achievements against stored data; returns newly unlocked (in catalog order). Also emits feed posts and pushes. */
export async function checkAchievements(user: User, tz: number, at: Date = nowUtc()) {
  const { ACHIEVEMENT_BY_ID, ACHIEVEMENTS, computeMetrics, earnedIds } = await import("./achievements");
  const db = sql();
  const have = new Set<string>((user.achievements || []).map((a: { id: string }) => a.id));
  const [fresh] = await db<User[]>`select * from profiles where id = ${user.id}`;
  Object.assign(user, fresh || {});
  const summary = await buildDaySummary(user, localToday(tz, at), tz, at);
  const t = summary.targets;
  const metrics = await computeMetrics(user, t, tz, at);
  const earned = earnedIds(metrics);
  const streak: number = user.streak_days ?? 0;

  // Python iterated a set here (arbitrary order); catalog order keeps it deterministic.
  const newIds = ACHIEVEMENTS.map(a => a.id).filter(id => earned.has(id) && !have.has(id));
  if (summary.entries && summary.buddy.state !== "full" && isConsistentDay(summary.calories_in, summary.calories_burned, t.calories, summary.exercise_adds_calories)
    && summary.protein_g >= t.protein_g) await emitPost(user, "daily_goal", "Hit today's calorie and protein goals", tz, null, at);
  if (summary.protein_g >= t.protein_g) await emitPost(user, "protein_goal", "Hit my protein goal today", tz, null, at);
  if (summary.water_ml >= t.water_ml) await emitPost(user, "hydration_goal", "Water goal complete", tz, null, at);
  if ([3, 7, 14, 30, 60, 100].includes(streak))
    await emitPost(user, "streak", `Reached a ${streak}-day logging streak`, tz, { key: `streak_${streak}`, streak }, at);
  if (!newIds.length) return [];
  for (const i of newIds) {
    const a = ACHIEVEMENT_BY_ID[i];
    await emitPost(user, "achievement", `Earned the ${a.name} badge`, tz, { key: i, achievement_id: i }, at);
    if (a.reward) await emitPost(user, "cosmetic", `Unlocked ${COSMETIC_BY_ID[a.reward].name} for Nom`, tz, { key: a.reward, cosmetic_id: a.reward }, at);
  }
  const stamp = pyIso(at)!;
  const newDocs = newIds.map(id => ({ id, unlocked_at: stamp }));
  const rewards = newIds.map(i => ACHIEVEMENT_BY_ID[i].reward).filter((r): r is string => Boolean(r));
  await db`update profiles set
    achievements = coalesce(achievements, '[]'::jsonb) || ${json(newDocs)},
    unlocked_cosmetics = coalesce(unlocked_cosmetics, '[]'::jsonb) || coalesce((
      select jsonb_agg(r order by ord) from jsonb_array_elements(${json(rewards)}) with ordinality as x(r, ord)
      where not coalesce(unlocked_cosmetics, '[]'::jsonb) @> jsonb_build_array(r)), '[]'::jsonb)
    where id = ${user.id}`;
  user.achievements = [...(user.achievements || []), ...newDocs];
  user.unlocked_cosmetics = [...new Set([...(user.unlocked_cosmetics || []), ...rewards])];
  for (const i of newIds) {
    const a = ACHIEVEMENT_BY_ID[i];
    await notifier(user, "achievements", "Achievement unlocked! 🏆", `${a.name} — ${a.description.replace(/[.!]+$/, "")}! 🎉`, "/achievements", `${user.id}:ach:${i}`);
  }
  return newIds.map(i => {
    const a = ACHIEVEMENT_BY_ID[i];
    return { ...a, reward_name: a.reward ? COSMETIC_BY_ID[a.reward].name : null, unlocked_at: stamp };
  });
}

// --- cosmetics catalog (add rows here, UI renders from data) ---------------------
export type Cosmetic = {
  id: string; name: string; category: string; asset: string; premium_required: boolean; unlock_type: string; active: boolean; sort_order: number; legendary?: boolean;
};

export const COSMETICS: Cosmetic[] = [
  {"id": "shape_round", "name": "Classic Nom", "category": "shape", "asset": "shape_round", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "shape_squircle", "name": "Marshmallow", "category": "shape", "asset": "shape_squircle", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 51},
  {"id": "shape_bean", "name": "Jelly Bean", "category": "shape", "asset": "shape_bean", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "shape_dumpling", "name": "Dumpling", "category": "shape", "asset": "shape_dumpling", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "shape_cloud", "name": "Cloud Puff", "category": "shape", "asset": "shape_cloud", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "shape_drop", "name": "Little Droplet", "category": "shape", "asset": "shape_drop", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "shoes_none", "name": "Barefoot", "category": "shoes", "asset": "shoes_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "shoes_sneakers", "name": "Fresh Kicks", "category": "shoes", "asset": "shoes_sneakers", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "shoes_duck", "name": "Duck Slippers", "category": "shoes", "asset": "shoes_duck", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "shoes_rocket", "name": "Rocket Boots", "category": "shoes", "asset": "shoes_rocket", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 114, "legendary": false},
  {"id": "shoes_skates", "name": "Disco Skates", "category": "shoes", "asset": "shoes_skates", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "shoes_hightops", "name": "High-Tops", "category": "shoes", "asset": "shoes_hightops", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "shoes_slides", "name": "Pool Slides", "category": "shoes", "asset": "shoes_slides", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "shoes_cowboy", "name": "Cowboy Boots", "category": "shoes", "asset": "shoes_cowboy", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 57},
  {"id": "shoes_gold", "name": "Golden Kicks", "category": "shoes", "asset": "shoes_gold", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 58},
  {"id": "shoes_flame", "name": "Flame Runners", "category": "shoes", "asset": "shoes_flame", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 59},
  {"id": "skin_classic", "name": "Classic", "category": "skin", "asset": "skin_classic", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "skin_peach", "name": "Peach", "category": "skin", "asset": "skin_peach", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "skin_strawberry", "name": "Strawberry", "category": "skin", "asset": "skin_strawberry", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "skin_blueberry", "name": "Blueberry", "category": "skin", "asset": "skin_blueberry", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "skin_mint", "name": "Mint", "category": "skin", "asset": "skin_mint", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "skin_midnight", "name": "Midnight", "category": "skin", "asset": "skin_midnight", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "skin_lavender", "name": "Lavender", "category": "skin", "asset": "skin_lavender", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "skin_lemon", "name": "Lemonade", "category": "skin", "asset": "skin_lemon", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 57},
  {"id": "skin_galaxy", "name": "Galaxy", "category": "skin", "asset": "skin_galaxy", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 58},
  {"id": "hat_none", "name": "None", "category": "hat", "asset": "hat_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "hat_cap", "name": "Baseball Cap", "category": "hat", "asset": "hat_cap", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "hat_beanie", "name": "Beanie", "category": "hat", "asset": "hat_beanie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "hat_cowboy", "name": "Cowboy Hat", "category": "hat", "asset": "hat_cowboy", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "hat_chef", "name": "Chef Hat", "category": "hat", "asset": "hat_chef", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 107, "legendary": false},
  {"id": "hat_crown", "name": "Crown", "category": "hat", "asset": "hat_crown", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "hat_party", "name": "Party Hat", "category": "hat", "asset": "hat_party", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "hat_gold_crown", "name": "Gold Crown", "category": "hat", "asset": "hat_gold_crown", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 108, "legendary": false},
  {"id": "hat_cheese", "name": "Cheese Head", "category": "hat", "asset": "hat_cheese", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 58},
  {"id": "hat_beer", "name": "Beer Can Hat", "category": "hat", "asset": "hat_beer", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 59},
  {"id": "hat_pancakes", "name": "Pancake Stack", "category": "hat", "asset": "hat_pancakes", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 60},
  {"id": "hat_ufo", "name": "UFO Pilot", "category": "hat", "asset": "hat_ufo", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 112, "legendary": false},
  {"id": "hat_wizard", "name": "Wizard Hat", "category": "hat", "asset": "hat_wizard", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 62},
  {"id": "hat_grad", "name": "Graduation Cap", "category": "hat", "asset": "hat_grad", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 63},
  {"id": "hat_viking", "name": "Viking Helmet", "category": "hat", "asset": "hat_viking", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 64},
  {"id": "hat_propeller", "name": "Propeller Hat", "category": "hat", "asset": "hat_propeller", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 65},
  {"id": "hat_halo", "name": "Halo", "category": "hat", "asset": "hat_halo", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 66},
  {"id": "hat_cat", "name": "Cat Ears", "category": "hat", "asset": "hat_cat", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 67},
  {"id": "hat_bucket", "name": "Bucket Hat", "category": "hat", "asset": "hat_bucket", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 68},
  {"id": "glasses_none", "name": "None", "category": "glasses", "asset": "glasses_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "glasses_round", "name": "Round Glasses", "category": "glasses", "asset": "glasses_round", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 51},
  {"id": "glasses_sun", "name": "Sunglasses", "category": "glasses", "asset": "glasses_sun", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "glasses_star", "name": "Star Shades", "category": "glasses", "asset": "glasses_star", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "glasses_heart", "name": "Heart Glasses", "category": "glasses", "asset": "glasses_heart", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "glasses_aviator", "name": "Aviators", "category": "glasses", "asset": "glasses_aviator", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "glasses_monocle", "name": "Monocle", "category": "glasses", "asset": "glasses_monocle", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "acc_none", "name": "None", "category": "accessory", "asset": "acc_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "acc_headphones", "name": "Headphones", "category": "accessory", "asset": "acc_headphones", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "acc_backpack", "name": "Backpack", "category": "accessory", "asset": "acc_backpack", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "acc_headband", "name": "NomNom Headband", "category": "accessory", "asset": "acc_headband", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 101, "legendary": false},
  {"id": "acc_sweatband", "name": "Sweatband", "category": "accessory", "asset": "acc_sweatband", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 100, "legendary": false},
  {"id": "acc_bowtie", "name": "Bow Tie", "category": "accessory", "asset": "acc_bowtie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "acc_moustache", "name": "Sir Nom", "category": "accessory", "asset": "acc_moustache", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 57},
  {"id": "acc_floatie", "name": "Pool Party", "category": "accessory", "asset": "acc_floatie", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 102, "legendary": false},
  {"id": "acc_wings", "name": "Tiny Wings", "category": "accessory", "asset": "acc_wings", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 59},
  {"id": "acc_chain", "name": "Gold Chain", "category": "accessory", "asset": "acc_chain", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 60},
  {"id": "acc_cape", "name": "Mini Cape", "category": "accessory", "asset": "acc_cape", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 61},
  {"id": "acc_fanny", "name": "Fanny Pack", "category": "accessory", "asset": "acc_fanny", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 63},
  {"id": "acc_clown", "name": "Clown Nose", "category": "accessory", "asset": "acc_clown", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 65},
  {"id": "acc_shaker", "name": "Protein Shaker", "category": "accessory", "asset": "acc_shaker", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 66},
  {"id": "acc_devil_wings", "name": "Devil Wings", "category": "accessory", "asset": "acc_devil_wings", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 67},
  {"id": "outfit_none", "name": "None", "category": "outfit", "asset": "outfit_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "outfit_hoodie", "name": "Hoodie", "category": "outfit", "asset": "outfit_hoodie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 51},
  {"id": "outfit_gym", "name": "Gym Outfit", "category": "outfit", "asset": "outfit_gym", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 104, "legendary": false},
  {"id": "outfit_business", "name": "Business", "category": "outfit", "asset": "outfit_business", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 105, "legendary": false},
  {"id": "outfit_chef", "name": "Chef", "category": "outfit", "asset": "outfit_chef", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "outfit_athlete", "name": "Athlete", "category": "outfit", "asset": "outfit_athlete", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 109, "legendary": false},
  {"id": "outfit_denim", "name": "Overalls", "category": "outfit", "asset": "outfit_denim", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "outfit_pajamas", "name": "Sleepy Stripes", "category": "outfit", "asset": "outfit_pajamas", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 103, "legendary": false},
  {"id": "outfit_astronaut", "name": "Space Cadet", "category": "outfit", "asset": "outfit_astronaut", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 113, "legendary": false},
  {"id": "outfit_superhero", "name": "Super Nom", "category": "outfit", "asset": "outfit_superhero", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 115, "legendary": true},
  {"id": "outfit_pirate", "name": "Captain Nom", "category": "outfit", "asset": "outfit_pirate", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 116, "legendary": true},
  {"id": "outfit_varsity", "name": "Varsity Jacket", "category": "outfit", "asset": "outfit_varsity", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 61},
  {"id": "outfit_tuxedo", "name": "Tuxedo", "category": "outfit", "asset": "outfit_tuxedo", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 62},
  {"id": "outfit_basketball", "name": "Basketball Jersey", "category": "outfit", "asset": "outfit_basketball", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 63},
  {"id": "outfit_tracksuit", "name": "Retro Tracksuit", "category": "outfit", "asset": "outfit_tracksuit", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 64},
  {"id": "outfit_ninja", "name": "Ninja", "category": "outfit", "asset": "outfit_ninja", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 65},
  {"id": "outfit_knight", "name": "Knight", "category": "outfit", "asset": "outfit_knight", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 66},
  {"id": "outfit_wizard", "name": "Wizard Robe", "category": "outfit", "asset": "outfit_wizard", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 67},
  {"id": "outfit_dino", "name": "Dino Costume", "category": "outfit", "asset": "outfit_dino", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 68},
  {"id": "outfit_broccoli", "name": "Broccoli Costume", "category": "outfit", "asset": "outfit_broccoli", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 69},
  {"id": "outfit_carbs", "name": "I ♥ CARBS Tee", "category": "outfit", "asset": "outfit_carbs", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 70},
  {"id": "outfit_cheatday", "name": "CHEAT DAY Tee", "category": "outfit", "asset": "outfit_cheatday", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 71},
  {"id": "bg_cream", "name": "Cream", "category": "background", "asset": "bg_cream", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "bg_sunrise", "name": "Sunrise", "category": "background", "asset": "bg_sunrise", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 51},
  {"id": "bg_ocean", "name": "Ocean", "category": "background", "asset": "bg_ocean", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 106, "legendary": false},
  {"id": "bg_forest", "name": "Forest", "category": "background", "asset": "bg_forest", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "bg_night", "name": "Night Sky", "category": "background", "asset": "bg_night", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 110, "legendary": false},
  {"id": "bg_confetti", "name": "Confetti", "category": "background", "asset": "bg_confetti", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 111, "legendary": false},
  {"id": "bg_beach", "name": "Beach Day", "category": "background", "asset": "bg_beach", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "bg_sunset", "name": "Golden Hour", "category": "background", "asset": "bg_sunset", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 57},
  {"id": "bg_space", "name": "Deep Space", "category": "background", "asset": "bg_space", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 58},
  {"id": "bg_neon", "name": "Neon City", "category": "background", "asset": "bg_neon", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 59},
  {"id": "bg_meadow", "name": "Meadow", "category": "background", "asset": "bg_meadow", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 60},
  {"id": "bg_candy", "name": "Candy Shop", "category": "background", "asset": "bg_candy", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 61},
  {"id": "effect_none", "name": "None", "category": "effect", "asset": "effect_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "effect_fire", "name": "Fire Aura", "category": "effect", "asset": "effect_fire", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 51},
  {"id": "effect_electric", "name": "Electric Aura", "category": "effect", "asset": "effect_electric", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 52},
  {"id": "effect_rainbow", "name": "Rainbow Aura", "category": "effect", "asset": "effect_rainbow", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 53},
  {"id": "effect_frost", "name": "Frost Aura", "category": "effect", "asset": "effect_frost", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 54},
  {"id": "effect_hearts", "name": "Floating Hearts", "category": "effect", "asset": "effect_hearts", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 55},
  {"id": "effect_stars", "name": "Orbiting Stars", "category": "effect", "asset": "effect_stars", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 56},
  {"id": "effect_bubbles", "name": "Bubbles", "category": "effect", "asset": "effect_bubbles", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 57},
  {"id": "effect_gold", "name": "Golden Glow", "category": "effect", "asset": "effect_gold", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 58},
];
export const DEFAULT_EQUIPPED: Record<string, string> = {"skin": "skin_classic", "hat": "hat_none", "glasses": "glasses_none", "accessory": "acc_none", "outfit": "outfit_none", "background": "bg_cream", "shape": "shape_round", "shoes": "shoes_none", "effect": "effect_none"};
export const SCORE_EXPLANATION = "Nutrition Score (0–100) is calculated from today's log only:\n• Calories — up to 40 pts for landing within 10% of your target (partial credit up to 30% off)\n• Protein — up to 30 pts for reaching your protein target\n• Water — up to 20 pts for reaching your water goal\n• Logging — 10 pts for logging 3+ items\nIt's a consistency tool, not a medical or health assessment.";

export const COSMETIC_BY_ID: Record<string, Cosmetic> = Object.fromEntries(COSMETICS.map(c => [c.id, c]));

export function cosmeticAvailable(c: Cosmetic, user: Record<string, any>): boolean {
  if (c.unlock_type === "free") return true;
  if (c.unlock_type === "premium") return isPremium(user);
  return (user.unlocked_cosmetics || []).includes(c.id);
}

/** Equipped set with premium items falling back to defaults when entitlement lapsed (ownership preserved). */
export function equippedFor(user: Record<string, any>): Record<string, string> {
  const eq: Record<string, string> = { ...DEFAULT_EQUIPPED, ...(user.buddy?.equipped || {}) };
  const out: Record<string, string> = {};
  for (const [cat, cid] of Object.entries(eq)) {
    const c = COSMETIC_BY_ID[cid];
    if (c && cosmeticAvailable(c, user)) out[cat] = cid;
    else if (cat in DEFAULT_EQUIPPED) out[cat] = DEFAULT_EQUIPPED[cat];
    // Python raised KeyError (HTTP 500) for an unknown category holding an unusable id; we drop that slot instead.
  }
  return out;
}
