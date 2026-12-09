// Exercise energy expenditure from MET values (Compendium of Physical Activities, Ainsworth et al. 2011 edition), ported
// from exercise_met.py. kcal = MET × body weight (kg) × duration (h). The AI only maps free text to (activity, intensity,
// duration, distance); the number is always computed here, deterministically, from the table and the stored weight.
import { pyRound } from "./core";

export type MetRow = { name: string; default: string; levels: Record<string, [number, string]> };

// activity -> {intensity: [MET, label]}; "default" names the intensity assumed when the person doesn't say.
export const MET_TABLE: Record<string, MetRow> = {"walking": {"name": "Walking", "default": "moderate", "levels": {"slow": [2.8, "slow, ~2 mph"], "moderate": [3.5, "moderate, ~3 mph"], "brisk": [4.3, "brisk, ~3.5 mph"], "very_brisk": [5.0, "very brisk, ~4 mph"], "uphill": [5.3, "uphill / hilly"]}}, "hiking": {"name": "Hiking", "default": "moderate", "levels": {"moderate": [6.0, "cross-country"], "vigorous": [7.3, "steep or with pack"]}}, "running": {"name": "Running", "default": "moderate", "levels": {"light": [8.3, "~5 mph / 12 min per mile"], "moderate": [9.8, "~6 mph / 10 min per mile"], "brisk": [11.0, "~7 mph / 8.5 min per mile"], "vigorous": [11.8, "~8 mph / 7.5 min per mile"], "very_vigorous": [12.8, "~9 mph / 6.7 min per mile"]}}, "cycling": {"name": "Cycling", "default": "moderate", "levels": {"light": [4.0, "leisure, <10 mph"], "moderate": [6.8, "10–12 mph"], "brisk": [8.0, "12–14 mph"], "vigorous": [10.0, "14–16 mph"], "very_vigorous": [12.0, "16–19 mph, racing"]}}, "stationary_bike": {"name": "Stationary bike", "default": "moderate", "levels": {"light": [3.5, "light effort"], "moderate": [6.8, "moderate effort"], "vigorous": [8.8, "vigorous effort"]}}, "weightlifting": {"name": "Weight lifting", "default": "moderate", "levels": {"moderate": [3.5, "light–moderate, 8–15 reps"], "vigorous": [6.0, "vigorous / powerlifting"]}}, "circuit_training": {"name": "Circuit / HIIT", "default": "vigorous", "levels": {"moderate": [4.3, "moderate effort"], "vigorous": [8.0, "vigorous, minimal rest"]}}, "calisthenics": {"name": "Calisthenics", "default": "moderate", "levels": {"light": [2.8, "light effort"], "moderate": [3.8, "moderate effort"], "vigorous": [8.0, "vigorous, push-ups/pull-ups"]}}, "basketball": {"name": "Basketball", "default": "game", "levels": {"shooting": [4.5, "shooting around"], "general": [6.5, "casual, non-game"], "game": [8.0, "playing a game"]}}, "soccer": {"name": "Soccer", "default": "casual", "levels": {"casual": [7.0, "casual"], "competitive": [10.0, "competitive"]}}, "tennis": {"name": "Tennis", "default": "general", "levels": {"doubles": [4.5, "doubles"], "general": [7.3, "singles / general"]}}, "pickleball": {"name": "Pickleball", "default": "general", "levels": {"general": [4.5, "general"]}}, "volleyball": {"name": "Volleyball", "default": "general", "levels": {"general": [4.0, "non-competitive"], "competitive": [6.0, "competitive / beach"]}}, "swimming": {"name": "Swimming", "default": "moderate", "levels": {"light": [6.0, "leisurely"], "moderate": [5.8, "laps, moderate"], "vigorous": [9.8, "laps, fast"]}}, "rowing": {"name": "Rowing", "default": "moderate", "levels": {"light": [4.8, "light"], "moderate": [7.0, "moderate"], "vigorous": [8.5, "vigorous"]}}, "elliptical": {"name": "Elliptical", "default": "moderate", "levels": {"moderate": [5.0, "moderate effort"]}}, "stair_climbing": {"name": "Stair climbing", "default": "moderate", "levels": {"moderate": [4.0, "slow pace"], "vigorous": [8.8, "fast pace"]}}, "jump_rope": {"name": "Jump rope", "default": "moderate", "levels": {"moderate": [11.8, "moderate, ~100 skips/min"], "vigorous": [12.3, "fast"]}}, "yoga": {"name": "Yoga", "default": "hatha", "levels": {"hatha": [2.5, "hatha / gentle"], "power": [4.0, "power / vinyasa"]}}, "pilates": {"name": "Pilates", "default": "general", "levels": {"general": [3.0, "general"]}}, "stretching": {"name": "Stretching", "default": "general", "levels": {"general": [2.3, "mild stretching"]}}, "dancing": {"name": "Dancing", "default": "general", "levels": {"general": [5.0, "general"], "aerobic": [7.3, "aerobic / high impact"]}}, "boxing": {"name": "Boxing", "default": "bag", "levels": {"bag": [5.5, "punching bag"], "sparring": [7.8, "sparring"]}}, "martial_arts": {"name": "Martial arts", "default": "general", "levels": {"general": [10.3, "judo, karate, kickboxing"]}}, "climbing": {"name": "Rock climbing", "default": "general", "levels": {"general": [5.8, "general"], "vigorous": [7.5, "ascending"]}}, "skiing": {"name": "Skiing", "default": "moderate", "levels": {"moderate": [5.3, "downhill, moderate"], "vigorous": [9.0, "cross-country, moderate"]}}, "skating": {"name": "Skating", "default": "general", "levels": {"general": [7.0, "ice or roller, general"]}}, "golf": {"name": "Golf", "default": "walking", "levels": {"cart": [3.5, "using a cart"], "walking": [4.8, "walking, carrying clubs"]}}, "baseball": {"name": "Baseball / softball", "default": "general", "levels": {"general": [5.0, "general"]}}, "football": {"name": "Football", "default": "touch", "levels": {"touch": [8.0, "touch / flag"], "competitive": [8.0, "competitive"]}}, "kayaking": {"name": "Kayaking / paddling", "default": "moderate", "levels": {"moderate": [5.0, "moderate"]}}, "housework": {"name": "Housework", "default": "general", "levels": {"general": [3.3, "cleaning, general"]}}, "gardening": {"name": "Gardening / yard work", "default": "general", "levels": {"general": [3.8, "general"]}}, "other": {"name": "Other activity", "default": "moderate", "levels": {"light": [3.0, "light effort"], "moderate": [5.0, "moderate effort"], "vigorous": [8.0, "vigorous effort"]}}};


const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// Pace → intensity for distance+time inputs (speed in mph).
const RUN_SPEED: [number, string][] = [[5.5, "light"], [6.5, "moderate"], [7.5, "brisk"], [8.5, "vigorous"], [99, "very_vigorous"]];
const BIKE_SPEED: [number, string][] = [[10, "light"], [12, "moderate"], [14, "brisk"], [16, "vigorous"], [99, "very_vigorous"]];
const WALK_SPEED: [number, string][] = [[2.5, "slow"], [3.25, "moderate"], [3.75, "brisk"], [99, "very_brisk"]];

export function intensityFromPace(activity: string, distanceKm: number | null | undefined, durationMin: number | null | undefined): string | null {
  if (!distanceKm || !durationMin) return null;
  const mph = (distanceKm / 1.609) / (durationMin / 60);
  const table = ({ running: RUN_SPEED, cycling: BIKE_SPEED, walking: WALK_SPEED } as Record<string, [number, string][]>)[activity];
  if (!table) return null;
  for (const [limit, level] of table) if (mph < limit) return level;
  return table[table.length - 1][1];
}

const SYNONYMS: Record<string, string> = {
  hard: "vigorous", intense: "vigorous", high: "vigorous", fast: "vigorous", heavy: "vigorous", tough: "vigorous", all_out: "very_vigorous",
  max: "very_vigorous", sprint: "very_vigorous", very_intense: "very_vigorous", very_hard: "very_vigorous", extreme: "very_vigorous", easy: "light", gentle: "light", leisurely: "light", relaxed: "light", low: "light",
  casual: "light", medium: "moderate", normal: "moderate", average: "moderate", steady: "moderate", quick: "brisk",
};
// When the requested level doesn't exist for an activity, fall back to the closest one it does have.
const FALLBACK: Record<string, string[]> = {
  very_vigorous: ["vigorous", "competitive", "game", "sparring", "power", "aerobic", "brisk"],
  vigorous: ["very_vigorous", "competitive", "game", "sparring", "power", "aerobic", "very_brisk", "brisk", "uphill"],
  brisk: ["very_brisk", "vigorous", "moderate"], very_brisk: ["brisk", "vigorous"],
  moderate: ["general", "hatha", "casual", "bag", "walking", "touch"],
  light: ["slow", "moderate", "general", "shooting", "doubles", "cart", "hatha", "casual", "leisure"],
  slow: ["light", "moderate"],
};

function normalizeIntensity(row: MetRow, intensity: string | null | undefined): string | null {
  if (!intensity) return null;
  let want = intensity.trim().toLowerCase().replace(/ /g, "_").replace(/-/g, "_");
  want = has(SYNONYMS, want) ? SYNONYMS[want] : want;
  if (has(row.levels, want)) return want;
  for (const alt of has(FALLBACK, want) ? FALLBACK[want] : []) if (has(row.levels, alt)) return alt;
  return null;
}

/** [activity key, level, MET, label, assumed] — unknown activities resolve to "other". */
export function resolve(activity: string, intensity: string | null | undefined): [string, string, number, string, boolean] {
  const key = has(MET_TABLE, activity) ? activity : "other";
  const row = MET_TABLE[key];
  let lvl = normalizeIntensity(row, intensity);
  const assumed = lvl === null;
  lvl = lvl ?? row.default;
  const [met, label] = row.levels[lvl];
  return [key, lvl, met, label, assumed];
}

// Everyday words for the UI. Internal keys stay stable (MET lookups); people see easy / moderate / intense / very intense.
const DISPLAY: Record<string, string> = {
  slow: "easy", light: "easy", moderate: "moderate", brisk: "intense", very_brisk: "very intense", vigorous: "very intense",
  very_vigorous: "all-out", uphill: "uphill", hatha: "gentle", power: "power", shooting: "shooting around", general: "casual",
  game: "game", casual: "casual", competitive: "competitive", doubles: "doubles", bag: "bag work", sparring: "sparring",
  cart: "with cart", walking: "walking", touch: "touch / flag", aerobic: "high energy",
};

export function displayName(activityKey: string, level: string): string {
  const levels = (has(MET_TABLE, activityKey) ? MET_TABLE[activityKey] : MET_TABLE.other).levels;
  // Activities without a "brisk" tier: vigorous is simply "intense" (and very_vigorous "very intense").
  if (!has(levels, "brisk")) {
    if (level === "vigorous") return "intense";
    if (level === "very_vigorous") return "very intense";
  }
  return has(DISPLAY, level) ? DISPLAY[level] : level.replace(/_/g, " ");
}

export function levelsOut(activityKey: string) {
  const key = has(MET_TABLE, activityKey) ? activityKey : "other";
  return Object.entries(MET_TABLE[key].levels).map(([lk, [m, lb]]) => ({ key: lk, met: m, label: lb, display: displayName(key, lk) }));
}

export const caloriesBurned = (met: number, weightKg: number, durationMin: number) => pyRound(met * weightKg * (durationMin / 60));

export const catalog = () => Object.entries(MET_TABLE).map(([k, row]) => ({ key: k, name: row.name, default: row.default, levels: levelsOut(k) }));
