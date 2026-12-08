// Deterministic nutrition logic: targets, nutrition score, Buddy state, streaks, achievements, cosmetics catalog.
// Ported from backend/nutrition.py. Catalog tables are generated from the Python source.
import { sql, json, newId, nowUtc, pyIso, pyRound, pyInt, dayBounds, localToday, localNow, addDays, weekKey, isoWeekday } from "./core";
import { DEFAULT_TARGETS, type User } from "./auth";
import { getNomState, type NomState } from "./nomState";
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

  const proteinPerKg = goal === "lose" ? 2.0 : goal === "gain" ? 1.8 : 1.6;
  const protein_g = pyRound(Math.min(w * proteinPerKg, (calories * 0.35) / 4));
  rationale.push(`Protein: ${pyFloatStr(proteinPerKg)} g per kg of body weight (${protein_g} g), in line with the ISSN position stand for ${goal === "lose" ? "preserving muscle in a deficit" : "building and maintaining lean mass"}.`);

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
  date: string; calories_in: number; calories_burned: number; protein_g: number; carbs_g: number; fat_g: number;
  water_ml: number; entries: number; meals_logged: number; targets: Targets; nutrition_score: number;
  day_label: string; moods: string[]; buddy: BuddyState; nom: NomState;
};
export type BuddyState = { state: string; headline: string | null; message: string | null; nom: NomState };

/** Thin wrapper over the Nom State Engine; keeps the legacy `state` field for older clients. */
export function buddyState(summary: Pick<DaySummary, "calories_in" | "protein_g" | "carbs_g" | "fat_g" | "water_ml" | "entries" | "calories_burned" | "nutrition_score">,
  t: Targets, hour: number, moods: string[] | null = null, nomName = "Nom"): BuddyState {
  const nom = getNomState({
    moods: moods ?? [], calories_consumed: summary.calories_in, calorie_goal: t.calories,
    protein_consumed: summary.protein_g, protein_goal: t.protein_g, carbs_consumed: summary.carbs_g, carbs_goal: t.carbs_g,
    fat_consumed: summary.fat_g, fat_goal: t.fat_g, water_consumed: summary.water_ml, water_goal: t.water_ml,
    entries: summary.entries, hour, calories_burned: summary.calories_burned, nutrition_score: summary.nutrition_score, nom_name: nomName,
  });
  return { state: nom.legacyState, headline: nom.headline, message: nom.message, nom };
}

export async function moodsForDay(user: { id: string }, day: string): Promise<string[]> {
  const [row] = await sql()<{ states: string[] | null }[]>`select states from mood_checkins where user_id = ${user.id} and date = ${day}`;
  return row ? [...(row.states ?? [])] : [];
}

export function dayLabel(summary: { entries: number; calories_in: number; nutrition_score: number }, t: Targets): string {
  if (summary.entries === 0) return "No entries";
  if (summary.calories_in - t.calories >= 100) return "Full & Sleepy";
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
  const exercises = await db<{ calories_burned: number }[]>`
    select calories_burned from exercise_logs where user_id = ${user.id} and logged_at >= ${start} and logged_at < ${end} order by id`;
  const t = userTargets(user);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + (Number(b) || 0), 0);

  const calIn = pyRound(sum(foods.map(f => f.calories)), 3);
  const protein = pyRound(sum(foods.map(f => f.protein_g)), 3);
  const carbs = pyRound(sum(foods.map(f => f.carbs_g)), 3);
  const fat = pyRound(sum(foods.map(f => f.fat_g)), 3);
  const calOut = pyInt(sum(exercises.map(e => e.calories_burned)));
  const waterMl = pyInt(sum(waters.map(w => w.amount_ml)));
  const score = nutritionScore(calIn, calOut, protein, waterMl, foods.length, t);
  const base = {
    date: day, calories_in: calIn, calories_burned: calOut, protein_g: protein, carbs_g: carbs, fat_g: fat,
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

// --- achievements ----------------------------------------------------------------
export type Achievement = { id: string; name: string; description: string; icon: string; reward?: string };

export const ACHIEVEMENTS: Achievement[] = [
  {"id": "first_meal", "name": "First Meal", "description": "Logged your first meal", "icon": "restaurant"},
  {"id": "hydrated", "name": "Hydrated", "description": "Reached your water goal", "icon": "water"},
  {"id": "protein_pro", "name": "Protein Pro", "description": "Reached your protein target", "icon": "barbell"},
  {"id": "streak_3", "name": "Three Day Streak", "description": "Logged 3 days in a row", "icon": "flame"},
  {"id": "streak_7", "name": "Seven Day Streak", "description": "Logged 7 days in a row", "icon": "flame", "reward": "acc_headband"},
  {"id": "streak_30", "name": "Thirty Day Streak", "description": "Logged 30 days in a row", "icon": "trophy", "reward": "hat_gold_crown"},
  {"id": "perfect_week", "name": "Perfect Week", "description": "7 days within your calorie range", "icon": "star"},
  {"id": "early_bird", "name": "Early Bird", "description": "Logged breakfast 5 times", "icon": "sunny", "reward": "acc_sweatband"},
];

const ACHIEVEMENT_BY_ID: Record<string, Achievement> = Object.fromEntries(ACHIEVEMENTS.map(a => [a.id, a]));

/** push.notify(user, pref, title, message, actionUrl, key). The push module registers itself with setAchievementNotifier. */
export type Notifier = (user: User, pref: string, title: string, message: string, actionUrl?: string | null, key?: string | null) => Promise<unknown>;
let notifier: Notifier = async () => false;
export function setAchievementNotifier(fn: Notifier) {
  notifier = fn;
}

const inCalorieRange = (s: DaySummary, t: Targets) =>
  s.entries > 0 && s.buddy.state !== "full" && Math.abs(s.calories_in - s.calories_burned - t.calories) <= t.calories * 0.1;

/** Evaluate achievements against stored data; returns newly unlocked (in catalog order). Also emits feed posts and pushes. */
export async function checkAchievements(user: User, tz: number, at: Date = nowUtc()): Promise<(Achievement & { unlocked_at: string })[]> {
  const db = sql();
  const have = new Set<string>((user.achievements || []).map((a: { id: string }) => a.id));
  const [fresh] = await db<User[]>`select * from profiles where id = ${user.id}`;
  Object.assign(user, fresh || {});
  const today = localToday(tz, at);
  const summary = await buildDaySummary(user, today, tz, at);
  const t = summary.targets;
  const earned = new Set<string>();
  if (summary.entries >= 1) earned.add("first_meal");
  if (summary.water_ml >= t.water_ml) earned.add("hydrated");
  if (summary.protein_g >= t.protein_g) earned.add("protein_pro");
  const streak: number = user.streak_days ?? 0;
  for (const n of [3, 7, 30]) if (streak >= n) earned.add(`streak_${n}`);
  if (!have.has("early_bird")) {
    const [{ n }] = await db<{ n: number }[]>`select count(*)::int as n from food_logs where user_id = ${user.id} and meal = 'breakfast'`;
    if (n >= 5) earned.add("early_bird");
  }
  if (!have.has("perfect_week") && streak >= 7) {
    let ok = 0;
    for (let i = 0; i < 7; i++) if (inCalorieRange(await buildDaySummary(user, addDays(today, -i), tz, at), t)) ok += 1;
    if (ok === 7) earned.add("perfect_week");
  }

  // Python iterated a set here (arbitrary order); catalog order keeps it deterministic.
  const newIds = ACHIEVEMENTS.map(a => a.id).filter(id => earned.has(id) && !have.has(id));
  if (inCalorieRange(summary, t) && summary.protein_g >= t.protein_g) await emitPost(user, "daily_goal", "Hit today's calorie and protein goals", tz, null, at);
  if (summary.protein_g >= t.protein_g) await emitPost(user, "protein_goal", "Hit my protein goal today", tz, null, at);
  if (summary.water_ml >= t.water_ml) await emitPost(user, "hydration_goal", "Water goal complete", tz, null, at);
  if ([3, 7, 14, 30, 60, 100].includes(streak))
    await emitPost(user, "streak", `Reached a ${streak}-day logging streak`, tz, { key: `streak_${streak}`, streak }, at);
  if (!newIds.length) return [];
  for (const i of newIds) {
    const a = ACHIEVEMENT_BY_ID[i];
    await emitPost(user, "achievement", `Earned the ${a.name} badge`, tz, { key: i, achievement_id: i }, at);
    if (a.reward) await emitPost(user, "cosmetic", `Unlocked ${COSMETIC_BY_ID[a.reward].name} for Buddy`, tz, { key: a.reward, cosmetic_id: a.reward }, at);
  }
  const stamp = pyIso(at);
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
    await notifier(user, "achievements", "Achievement unlocked!", `${a.name} — ${a.description}`, "/achievements", `${user.id}:ach:${i}`);
  }
  return newIds.map(i => ({ ...ACHIEVEMENT_BY_ID[i], unlocked_at: stamp! }));
}

// --- cosmetics catalog (add rows here, UI renders from data) ---------------------
export type Cosmetic = {
  id: string; name: string; category: string; asset: string; premium_required: boolean; unlock_type: string; active: boolean; sort_order: number;
};

export const COSMETICS: Cosmetic[] = [
  {"id": "shape_round", "name": "Classic Nom", "category": "shape", "asset": "shape_round", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "shape_squircle", "name": "Marshmallow", "category": "shape", "asset": "shape_squircle", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "shape_bean", "name": "Jelly Bean", "category": "shape", "asset": "shape_bean", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 2},
  {"id": "shape_dumpling", "name": "Dumpling", "category": "shape", "asset": "shape_dumpling", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 3},
  {"id": "shape_cloud", "name": "Cloud Puff", "category": "shape", "asset": "shape_cloud", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "shape_drop", "name": "Little Droplet", "category": "shape", "asset": "shape_drop", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 5},
  {"id": "shoes_none", "name": "Barefoot", "category": "shoes", "asset": "shoes_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "shoes_sneakers", "name": "Fresh Kicks", "category": "shoes", "asset": "shoes_sneakers", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "shoes_duck", "name": "Duck Slippers", "category": "shoes", "asset": "shoes_duck", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 2},
  {"id": "shoes_rocket", "name": "Rocket Boots", "category": "shoes", "asset": "shoes_rocket", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "shoes_skates", "name": "Disco Skates", "category": "shoes", "asset": "shoes_skates", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "skin_classic", "name": "Classic", "category": "skin", "asset": "skin_classic", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "skin_peach", "name": "Peach", "category": "skin", "asset": "skin_peach", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "skin_strawberry", "name": "Strawberry", "category": "skin", "asset": "skin_strawberry", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "skin_blueberry", "name": "Blueberry", "category": "skin", "asset": "skin_blueberry", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "skin_mint", "name": "Mint", "category": "skin", "asset": "skin_mint", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "skin_midnight", "name": "Midnight", "category": "skin", "asset": "skin_midnight", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 5},
  {"id": "hat_none", "name": "None", "category": "hat", "asset": "hat_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "hat_cap", "name": "Baseball Cap", "category": "hat", "asset": "hat_cap", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "hat_beanie", "name": "Beanie", "category": "hat", "asset": "hat_beanie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "hat_cowboy", "name": "Cowboy Hat", "category": "hat", "asset": "hat_cowboy", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "hat_chef", "name": "Chef Hat", "category": "hat", "asset": "hat_chef", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "hat_crown", "name": "Crown", "category": "hat", "asset": "hat_crown", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 5},
  {"id": "hat_party", "name": "Party Hat", "category": "hat", "asset": "hat_party", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 6},
  {"id": "hat_gold_crown", "name": "Gold Crown", "category": "hat", "asset": "hat_gold_crown", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 7},
  {"id": "hat_cheese", "name": "Cheese Head", "category": "hat", "asset": "hat_cheese", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 8},
  {"id": "hat_beer", "name": "Beer Can Hat", "category": "hat", "asset": "hat_beer", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 9},
  {"id": "hat_pancakes", "name": "Pancake Stack", "category": "hat", "asset": "hat_pancakes", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 10},
  {"id": "hat_ufo", "name": "UFO Pilot", "category": "hat", "asset": "hat_ufo", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 11},
  {"id": "glasses_none", "name": "None", "category": "glasses", "asset": "glasses_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "glasses_round", "name": "Round Glasses", "category": "glasses", "asset": "glasses_round", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "glasses_sun", "name": "Sunglasses", "category": "glasses", "asset": "glasses_sun", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "glasses_star", "name": "Star Shades", "category": "glasses", "asset": "glasses_star", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "acc_none", "name": "None", "category": "accessory", "asset": "acc_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "acc_scarf", "name": "Scarf", "category": "accessory", "asset": "acc_scarf", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "acc_headphones", "name": "Headphones", "category": "accessory", "asset": "acc_headphones", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "acc_backpack", "name": "Backpack", "category": "accessory", "asset": "acc_backpack", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "acc_headband", "name": "NomNom Headband", "category": "accessory", "asset": "acc_headband", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 4},
  {"id": "acc_sweatband", "name": "Sweatband", "category": "accessory", "asset": "acc_sweatband", "premium_required": false, "unlock_type": "achievement", "active": true, "sort_order": 5},
  {"id": "acc_bowtie", "name": "Bow Tie", "category": "accessory", "asset": "acc_bowtie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 6},
  {"id": "acc_moustache", "name": "Sir Nom", "category": "accessory", "asset": "acc_moustache", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 7},
  {"id": "acc_floatie", "name": "Pool Party", "category": "accessory", "asset": "acc_floatie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 8},
  {"id": "acc_wings", "name": "Tiny Wings", "category": "accessory", "asset": "acc_wings", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 9},
  {"id": "outfit_none", "name": "None", "category": "outfit", "asset": "outfit_none", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "outfit_hoodie", "name": "Hoodie", "category": "outfit", "asset": "outfit_hoodie", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 1},
  {"id": "outfit_gym", "name": "Gym Outfit", "category": "outfit", "asset": "outfit_gym", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "outfit_business", "name": "Business", "category": "outfit", "asset": "outfit_business", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "outfit_chef", "name": "Chef", "category": "outfit", "asset": "outfit_chef", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "outfit_athlete", "name": "Athlete", "category": "outfit", "asset": "outfit_athlete", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 5},
  {"id": "outfit_denim", "name": "Overalls", "category": "outfit", "asset": "outfit_denim", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 6},
  {"id": "outfit_pajamas", "name": "Sleepy Stripes", "category": "outfit", "asset": "outfit_pajamas", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 7},
  {"id": "outfit_astronaut", "name": "Space Cadet", "category": "outfit", "asset": "outfit_astronaut", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 8},
  {"id": "outfit_superhero", "name": "Super Nom", "category": "outfit", "asset": "outfit_superhero", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 9},
  {"id": "outfit_pirate", "name": "Captain Nom", "category": "outfit", "asset": "outfit_pirate", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 10},
  {"id": "bg_cream", "name": "Cream", "category": "background", "asset": "bg_cream", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 0},
  {"id": "bg_sunrise", "name": "Sunrise", "category": "background", "asset": "bg_sunrise", "premium_required": false, "unlock_type": "free", "active": true, "sort_order": 1},
  {"id": "bg_ocean", "name": "Ocean", "category": "background", "asset": "bg_ocean", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 2},
  {"id": "bg_forest", "name": "Forest", "category": "background", "asset": "bg_forest", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 3},
  {"id": "bg_night", "name": "Night Sky", "category": "background", "asset": "bg_night", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 4},
  {"id": "bg_confetti", "name": "Confetti", "category": "background", "asset": "bg_confetti", "premium_required": true, "unlock_type": "premium", "active": true, "sort_order": 5},
];
export const DEFAULT_EQUIPPED: Record<string, string> = {"skin": "skin_classic", "hat": "hat_none", "glasses": "glasses_none", "accessory": "acc_none", "outfit": "outfit_none", "background": "bg_cream", "shape": "shape_round", "shoes": "shoes_none"};
export const SCORE_EXPLANATION = "Nutrition Score (0–100) is calculated from today's log only:\n• Calories — up to 40 pts for landing within 10% of your target (partial credit up to 30% off)\n• Protein — up to 30 pts for reaching your protein target\n• Water — up to 20 pts for reaching your water goal\n• Logging — 10 pts for logging 3+ items\nIt's a consistency tool, not a medical or health assessment.";

export const COSMETIC_BY_ID: Record<string, Cosmetic> = Object.fromEntries(COSMETICS.map(c => [c.id, c]));

export function cosmeticAvailable(c: Cosmetic, user: Record<string, any>): boolean {
  if (c.unlock_type === "free") return true;
  if (c.unlock_type === "premium") return user.plan === "premium";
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
