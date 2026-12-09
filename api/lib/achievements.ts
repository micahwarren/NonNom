// Achievement catalog + deterministic evaluation from stored activity (ported from achievements.py).
// Everything is computed from persisted logs (food, water, exercise, weight, mood check-ins) and the stored streak, so
// refreshing a screen can never unlock anything and long-time users are credited retroactively. Nothing rewards
// undereating, excessive exercise or rapid weight loss.
import { addDays, localToday, nowUtc, sql } from "./core";
import { isConsistentDay, targetHistory, targetsForDay, type Targets } from "./nutrition";

export type Achievement = {
  id: string; name: string; description: string; icon: string; group: string; metric: string; threshold: number; reward?: string;
};

// metric: what to compare; threshold: >= value. Order = display order. "reward" = cosmetic unlocked with the badge.
// IDs are stable storage keys and intentionally no longer encode the threshold (e.g. "meals_500" = 150 foods).
export const ACHIEVEMENTS: Achievement[] = [
  {"id": "streak_3", "name": "Three Day Streak", "description": "Logged 3 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 3},
  {"id": "streak_7", "name": "Seven Day Streak", "description": "Logged 7 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 7, "reward": "acc_headband"},
  {"id": "streak_14", "name": "Two Week Streak", "description": "Logged 14 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 14},
  {"id": "streak_30", "name": "Thirty Day Streak", "description": "Logged 30 days in a row", "icon": "trophy", "group": "Streaks", "metric": "streak", "threshold": 30, "reward": "hat_gold_crown"},
  {"id": "streak_60", "name": "Sixty Day Streak", "description": "Logged 60 days in a row", "icon": "trophy", "group": "Streaks", "metric": "streak", "threshold": 60, "reward": "hat_ufo"},
  {"id": "streak_100", "name": "Century Streak", "description": "Logged 100 days in a row", "icon": "medal", "group": "Streaks", "metric": "streak", "threshold": 100, "reward": "outfit_superhero"},
  {"id": "streak_180", "name": "Half-Year Streak", "description": "Logged 180 days in a row", "icon": "medal", "group": "Streaks", "metric": "streak", "threshold": 180},
  {"id": "streak_365", "name": "Full Year Streak", "description": "Logged 365 days in a row", "icon": "ribbon", "group": "Streaks", "metric": "streak", "threshold": 365},
  {"id": "first_meal", "name": "First Meal", "description": "Logged your first meal", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 1},
  {"id": "meals_10", "name": "Getting Started", "description": "Logged 10 foods", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 10},
  {"id": "meals_50", "name": "Regular", "description": "Logged 50 foods", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 50},
  {"id": "meals_100", "name": "Foodie", "description": "Logged 100 foods", "icon": "fast-food", "group": "Meals", "metric": "meals", "threshold": 100},
  {"id": "meals_250", "name": "Dedicated", "description": "Logged 250 foods", "icon": "fast-food", "group": "Meals", "metric": "meals", "threshold": 250},
  {"id": "meals_500", "name": "Meal Master", "description": "Logged 150 foods", "icon": "pizza", "group": "Meals", "metric": "meals", "threshold": 150, "reward": "hat_chef"},
  {"id": "meals_2500", "name": "Mission Logger", "description": "Logged 400 foods", "icon": "ribbon", "group": "Meals", "metric": "meals", "threshold": 400, "reward": "outfit_astronaut"},
  {"id": "meals_1000", "name": "Seven Fifty", "description": "Logged 750 foods", "icon": "pizza", "group": "Meals", "metric": "meals", "threshold": 750},
  {"id": "early_bird", "name": "Early Bird", "description": "Logged breakfast 3 times", "icon": "sunny", "group": "Meals", "metric": "breakfasts", "threshold": 3, "reward": "acc_sweatband"},
  {"id": "early_bird_50", "name": "Morning Person", "description": "Logged breakfast 20 times", "icon": "sunny", "group": "Meals", "metric": "breakfasts", "threshold": 20},
  {"id": "protein_pro", "name": "Protein Pro", "description": "Reached your protein target", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 1},
  {"id": "protein_7", "name": "Protein Week", "description": "Hit your protein target on 7 days", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 7},
  {"id": "protein_30", "name": "Protein Fortnight", "description": "Hit your protein target on 14 days", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 14, "reward": "outfit_gym"},
  {"id": "protein_100", "name": "Protein Powerhouse", "description": "Hit your protein target on 45 days", "icon": "medal", "group": "Protein", "metric": "protein_days", "threshold": 45},
  {"id": "protein_365", "name": "Protein Legend", "description": "Hit your protein target on 100 days", "icon": "ribbon", "group": "Protein", "metric": "protein_days", "threshold": 100},
  {"id": "on_target_1", "name": "On Target", "description": "Finished a day within 300 kcal of your goal", "icon": "locate", "group": "Calories", "metric": "range_days", "threshold": 1},
  {"id": "perfect_week", "name": "Perfect Week", "description": "7 days in a row within 300 kcal of your goal", "icon": "star", "group": "Calories", "metric": "range_streak", "threshold": 7},
  {"id": "on_target_30", "name": "Steady Three Weeks", "description": "20 days within 300 kcal of your goal", "icon": "star", "group": "Calories", "metric": "range_days", "threshold": 20, "reward": "outfit_business"},
  {"id": "on_target_365", "name": "Balanced Sixty", "description": "60 days within 300 kcal of your goal", "icon": "ribbon", "group": "Calories", "metric": "range_days", "threshold": 60, "reward": "bg_confetti"},
  {"id": "on_target_100", "name": "Balanced 100", "description": "100 days within 300 kcal of your goal", "icon": "medal", "group": "Calories", "metric": "range_days", "threshold": 100},
  {"id": "hydrated", "name": "Hydrated", "description": "Reached your water goal", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 1},
  {"id": "water_7", "name": "Hydration Habit", "description": "Hit your water goal on 7 days", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 7},
  {"id": "water_30", "name": "Well Watered", "description": "Hit your water goal on 10 days", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 10, "reward": "acc_floatie"},
  {"id": "water_100", "name": "Ocean Nom", "description": "Hit your water goal on 25 days", "icon": "medal", "group": "Hydration", "metric": "water_days", "threshold": 25, "reward": "bg_ocean"},
  {"id": "water_365", "name": "Tidal Legend", "description": "Hit your water goal on 100 days", "icon": "ribbon", "group": "Hydration", "metric": "water_days", "threshold": 100},
  {"id": "move_1", "name": "First Move", "description": "Logged your first workout", "icon": "walk", "group": "Exercise", "metric": "exercise_sessions", "threshold": 1},
  {"id": "move_10", "name": "Getting Active", "description": "Logged 10 workouts", "icon": "walk", "group": "Exercise", "metric": "exercise_sessions", "threshold": 10},
  {"id": "move_50", "name": "Regular Mover", "description": "Logged 20 workouts", "icon": "bicycle", "group": "Exercise", "metric": "exercise_sessions", "threshold": 20, "reward": "outfit_athlete"},
  {"id": "move_200", "name": "Athlete", "description": "Logged 50 workouts", "icon": "medal", "group": "Exercise", "metric": "exercise_sessions", "threshold": 50, "reward": "shoes_rocket"},
  {"id": "minutes_600", "name": "Ten Hours Moving", "description": "10 hours of logged activity", "icon": "time", "group": "Exercise", "metric": "exercise_minutes", "threshold": 600},
  {"id": "minutes_3000", "name": "Twenty-Five Hours Moving", "description": "25 hours of logged activity", "icon": "time", "group": "Exercise", "metric": "exercise_minutes", "threshold": 1500},
  {"id": "active_days_30", "name": "Active Month", "description": "Exercised on 30 different days", "icon": "calendar", "group": "Exercise", "metric": "exercise_days", "threshold": 30},
  {"id": "active_days_100", "name": "Active 100", "description": "Exercised on 100 different days", "icon": "ribbon", "group": "Exercise", "metric": "exercise_days", "threshold": 100},
  {"id": "weigh_1", "name": "Baseline", "description": "Logged your first weigh-in", "icon": "scale", "group": "Progress", "metric": "weigh_ins", "threshold": 1},
  {"id": "weigh_10", "name": "Trend Watcher", "description": "Logged 10 weigh-ins", "icon": "scale", "group": "Progress", "metric": "weigh_ins", "threshold": 10},
  {"id": "weigh_30", "name": "Data Driven", "description": "Logged 30 weigh-ins", "icon": "analytics", "group": "Progress", "metric": "weigh_ins", "threshold": 30},
  {"id": "weigh_100", "name": "Long Game", "description": "Logged 100 weigh-ins", "icon": "medal", "group": "Progress", "metric": "weigh_ins", "threshold": 100},
  {"id": "mood_1", "name": "Checked In", "description": "Told Nom how you feel", "icon": "heart", "group": "Check-ins", "metric": "mood_checkins", "threshold": 1},
  {"id": "mood_7", "name": "Self Aware", "description": "7 daily check-ins", "icon": "heart", "group": "Check-ins", "metric": "mood_checkins", "threshold": 7},
  {"id": "mood_30", "name": "In Tune", "description": "10 daily check-ins", "icon": "heart-circle", "group": "Check-ins", "metric": "mood_checkins", "threshold": 10, "reward": "outfit_pajamas"},
  {"id": "mood_100", "name": "Mindful 45", "description": "45 daily check-ins", "icon": "medal", "group": "Check-ins", "metric": "mood_checkins", "threshold": 45},
  {"id": "days_7", "name": "First Week", "description": "Used NomNom on 7 days", "icon": "calendar", "group": "Consistency", "metric": "active_days", "threshold": 7},
  {"id": "days_30", "name": "One Month In", "description": "Used NomNom on 30 days", "icon": "calendar", "group": "Consistency", "metric": "active_days", "threshold": 30},
  {"id": "days_100", "name": "Forty-Five Days", "description": "Used NomNom on 45 days", "icon": "medal", "group": "Consistency", "metric": "active_days", "threshold": 45, "reward": "bg_night"},
  {"id": "days_365", "name": "A Hundred Days With Nom", "description": "Used NomNom on 100 days", "icon": "ribbon", "group": "Consistency", "metric": "active_days", "threshold": 100, "reward": "outfit_pirate"},
];
export const ACHIEVEMENT_BY_ID: Record<string, Achievement> = Object.fromEntries(ACHIEVEMENTS.map(a => [a.id, a]));

export type Metrics = Record<string, number>;

type DayRow = { cal: number; protein: number; water: number; burned: number; minutes: number; entries: number; exercise: number };

/** Lifetime counters from stored data. Goal-based day counts (protein / water / calorie range) only include days whose
 *  applicable targets are known from target_history; older days are skipped rather than judged against today's goals. */
export async function computeMetrics(user: Record<string, any>, _targets: Targets | null, tz: number, at: Date = nowUtc()): Promise<Metrics> {
  const history = await targetHistory(user, tz, at);
  const uid = user.id;
  const db = sql();
  const today = localToday(tz, at);
  const dayOf = (col: string) => db.unsafe(`to_char((${col} at time zone 'UTC') - make_interval(mins => ${Math.trunc(tz)}), 'YYYY-MM-DD')`);
  const [counts] = await db<Record<string, number>[]>`select
    (select count(*)::int from food_logs where user_id = ${uid}) as meals,
    (select count(*)::int from food_logs where user_id = ${uid} and meal = 'breakfast') as breakfasts,
    (select count(*)::int from exercise_logs where user_id = ${uid}) as exercise_sessions,
    (select count(*)::int from weight_logs where user_id = ${uid}) as weigh_ins,
    (select count(*)::int from mood_checkins where user_id = ${uid} and jsonb_typeof(states) = 'array' and jsonb_array_length(states) > 0) as mood_checkins`;
  const days = new Map<string, DayRow>();
  const bucket = (k: string) => {
    let d = days.get(k);
    if (!d) days.set(k, (d = { cal: 0, protein: 0, water: 0, burned: 0, minutes: 0, entries: 0, exercise: 0 }));
    return d;
  };
  for (const r of await db<{ d: string; cal: number; protein: number; n: number }[]>`select ${dayOf("logged_at")} as d,
      coalesce(sum(trunc(calories)), 0)::float8 as cal, coalesce(sum(protein_g), 0)::float8 as protein, count(*)::int as n
      from food_logs where user_id = ${uid} group by 1`) {
    const d = bucket(r.d); d.cal += r.cal; d.protein += r.protein; d.entries += r.n;
  }
  for (const r of await db<{ d: string; water: number }[]>`select ${dayOf("logged_at")} as d, coalesce(sum(amount_ml), 0)::float8 as water
      from water_logs where user_id = ${uid} group by 1`) bucket(r.d).water += r.water;
  for (const r of await db<{ d: string; burned: number; minutes: number; n: number }[]>`select ${dayOf("logged_at")} as d,
      coalesce(sum(calories_burned), 0)::float8 as burned, coalesce(sum(duration_min), 0)::float8 as minutes, count(*)::int as n
      from exercise_logs where user_id = ${uid} group by 1`) {
    const d = bucket(r.d); d.burned += r.burned; d.minutes += r.minutes; d.exercise += r.n;
  }
  for (const r of await db<{ d: string }[]>`select distinct ${dayOf("logged_at")} as d from weight_logs where user_id = ${uid}`) bucket(r.d);
  for (const r of await db<{ d: string }[]>`select distinct date as d from mood_checkins where user_id = ${uid}`) bucket(r.d);

  let proteinDays = 0, waterDays = 0, rangeDays = 0, exerciseDays = 0, minutes = 0;
  const rangeOk = new Set<string>();
  for (const [k, d] of days) {
    if (d.exercise) exerciseDays += 1;
    minutes += d.minutes;
    const snap = targetsForDay(history, k);
    if (!snap) continue; // goal for that day unknown -> not counted for goal-based badges
    const t = snap.targets;
    if (d.protein >= t.protein_g) proteinDays += 1;
    if (d.water >= t.water_ml) waterDays += 1;
    // Today only counts once the day is over (it can still change).
    if (k !== today && d.entries && isConsistentDay(d.cal, d.burned, t.calories, snap.exercise_adds_calories ?? false)) {
      rangeDays += 1; rangeOk.add(k);
    }
  }
  // Longest run of consecutive in-range days (for Perfect Week).
  let best = 0, run = 0;
  for (let i = 0; i < 400; i++) {
    if (rangeOk.has(addDays(today, -(1 + i)))) { run += 1; best = Math.max(best, run); }
    else run = 0;
  }
  return {
    streak: Math.max(Number(user.streak_days || 0), Number(user.longest_streak || 0)),
    meals: counts.meals, breakfasts: counts.breakfasts, exercise_sessions: counts.exercise_sessions,
    weigh_ins: counts.weigh_ins, mood_checkins: counts.mood_checkins,
    protein_days: proteinDays, water_days: waterDays, range_days: rangeDays, range_streak: best,
    exercise_days: exerciseDays, exercise_minutes: minutes, active_days: days.size,
  };
}

export const earnedIds = (m: Metrics) => new Set(ACHIEVEMENTS.filter(a => (m[a.metric] ?? 0) >= a.threshold).map(a => a.id));

export function progressFor(a: Achievement, m: Metrics) {
  const v = m[a.metric] ?? 0;
  return { value: Math.trunc(v), threshold: a.threshold, pct: a.threshold ? Math.min(1.0, v / a.threshold) : 1.0 };
}
