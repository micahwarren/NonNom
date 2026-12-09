// Centralized Nom State Engine, ported from backend/nom_state.py. Every place Nom appears derives its look from getNomState.
// Layers in priority order: health_state → body_state → hydration/macro → general. Data tables generated from the Python source.
import { pyInt, pyRound } from "./core";

type MoodRule = { expression: string; accessories: string[]; animation: string; severity: number; layer: string; body?: string };
export const MOOD_RULES: Record<string, MoodRule> = {
  "sick": {"expression": "sick", "accessories": ["thermometer", "blanket"], "animation": "shiver", "severity": 90, "layer": "health_state"},
  "headache": {"expression": "sick", "accessories": ["ice_pack"], "animation": "slow_idle", "severity": 80, "layer": "health_state"},
  "low_energy": {"expression": "tired", "accessories": ["pillow", "zzz"], "animation": "slow_idle", "severity": 70, "layer": "health_state"},
  "sore": {"expression": "sore", "accessories": ["bandage"], "animation": "stiff", "severity": 60, "layer": "health_state"},
  "stressed": {"expression": "stressed", "accessories": ["sweat"], "animation": "jitter", "severity": 55, "layer": "health_state"},
  "anxious": {"expression": "stressed", "accessories": ["sweat"], "animation": "jitter", "severity": 50, "layer": "health_state"},
  "sad": {"expression": "sad", "accessories": ["rain_cloud"], "animation": "slow_idle", "severity": 45, "layer": "health_state"},
  "unmotivated": {"expression": "tired", "accessories": [], "animation": "slow_idle", "severity": 40, "layer": "health_state"},
  "bloated": {"expression": "stuffed", "accessories": [], "animation": "slow_idle", "severity": 35, "layer": "body_state", "body": "bloated"},
  "full": {"expression": "stuffed", "accessories": [], "animation": "slow_idle", "severity": 34, "layer": "body_state", "body": "full"},
  "hungry": {"expression": "hungry", "accessories": ["food_cue"], "animation": "idle", "severity": 33, "layer": "body_state", "body": "slim"},
  "energetic": {"expression": "energetic", "accessories": ["sparkles"], "animation": "bounce", "severity": 20, "layer": "general"},
  "great": {"expression": "joyful", "accessories": ["sparkles"], "animation": "celebrate", "severity": 19, "layer": "general"},
  "happy": {"expression": "happy", "accessories": [], "animation": "bounce", "severity": 18, "layer": "general"},
  "rested": {"expression": "happy", "accessories": ["sun"], "animation": "idle", "severity": 17, "layer": "general"},
};

export const MOOD_MESSAGES: Record<string, string> = {
  "sick": "Take it easy today. Gentle food and fluids help.",
  "headache": "Dim the lights a bit and keep sipping water.",
  "low_energy": "Low-energy days count too. Small meals, steady pace.",
  "sore": "Sore muscles love protein and rest.",
  "stressed": "One thing at a time. A proper meal helps steady the day.",
  "anxious": "Deep breath. Regular meals keep energy steady.",
  "sad": "Be kind to yourself today. Comfort can still be nourishing.",
  "unmotivated": "No pressure. Logging one meal is plenty.",
  "bloated": "Lighter portions and water can help you feel settled.",
  "full": "Feeling stuffed. Let the next meal be lighter.",
  "hungry": "Hungry is a signal, not a failure. Let's find something good.",
  "energetic": "Great energy! Fuel it well.",
  "great": "Feeling great today. Keep the good streak rolling!",
  "happy": "Good mood, good food. Nice pairing.",
  "rested": "Well rested. Today's a good day for consistency.",
};

/** Short first-person lines Nom says when the app opens. Keyed by mood id first, then by expression as a fallback. */
export const VOICE_LINES: Record<string, string[]> = {
  "sick": ["Ugh… I don't feel so good either. Soup?", "We'll take it slow today, okay?", "Blanket day. Fluids and rest, friend."],
  "headache": ["Shh… quiet voices today.", "A big glass of water might help us both.", "Let's keep today gentle."],
  "low_energy": ["*yawn* Five more minutes…", "Low battery over here too. Snack?", "We can do slow today. Slow still counts."],
  "sore": ["Ow. Ow. Okay, moving carefully.", "Protein and rest fix everything, right?", "Stretch with me? Gently."],
  "stressed": ["Deep breath. In… and out. Better?", "One meal at a time. That's all we need.", "I've got your back today."],
  "anxious": ["Hey. You're okay. I'm right here.", "Let's keep things simple and steady today.", "Small steps. Regular meals. We've got this."],
  "sad": ["I'm here. No pressure today.", "Comfort food can still be good food.", "Rough day? Let's just get through it together."],
  "unmotivated": ["Meh day? Same. Log one thing and we're winning.", "No pep talk. Just… one bite at a time.", "Even a tiny log keeps us moving."],
  "bloated": ["Oof, we're a little puffy today.", "Lighter plates and water sound nice.", "I'll sit this one out on the couch."],
  "full": ["So. Full. Can't. Move.", "Next meal can be a light one, yeah?", "Food coma incoming…"],
  "hungry": ["Is it snack time yet? Asking for a friend.", "My tummy's rumbling too. Let's eat!", "Hungry is a signal. Let's answer it."],
  "energetic": ["Let's GO! What are we fueling today?", "Feeling zippy! Race you to lunch.", "Big energy day. Big protein day?"],
  "great": ["Best day ever? Let's make it count!", "You're glowing. I'm glowing. Everyone's glowing.", "Great mood, great food. Let's go!"],
  "happy": ["Good mood detected! Let's keep it rolling.", "Smiles all around. What's for lunch?", "Happy you, happy me."],
  "rested": ["Ahh, well rested. Today's going to be good.", "Good sleep unlocked. Let's eat well too.", "Fresh start energy!"],
  "stuffed": ["Zzz… wake me when it's tomorrow.", "We went a little past target. Fresh start tomorrow."],
  "thirsty": ["Water break? My mouth's a desert.", "Sip sip! We're behind on water."],
  "joyful": ["Look at us go! Nailed it.", "This is what a good day looks like!"],
  "tired": ["Let's finish strong, okay?", "A little more effort and we're there."],
  "neutral": ["Hey! Ready when you are.", "What are we eating today?", "Good to see you. Let's log something."],
};

/** Legacy 8-state field kept for older clients / analytics. */
export const LEGACY_STATE: Record<string, string> = {"sick": "tired", "tired": "tired", "sad": "tired", "sore": "tired", "stressed": "neutral", "stuffed": "full", "full": "full", "hungry": "neutral", "thirsty": "needs_hydration", "energetic": "excellent", "joyful": "celebrating", "happy": "doing_well", "neutral": "neutral"};
const HEALTH_HEADLINES: Record<string, string> = {
  sick: "Not feeling great...", headache: "Head's pounding...", low_energy: "Running on low...", sore: "A little achy...",
  stressed: "Feeling the pressure...", anxious: "A bit on edge...", sad: "Feeling down...", unmotivated: "Slow start...",
};
const BODY_HEADLINES: Record<string, string> = { bloated: "Feeling bloated...", full: "Pretty full...", hungry: "Getting hungry..." };

export type NomStateInput = {
  moods: string[]; calories_consumed: number; calorie_goal: number; protein_consumed: number; protein_goal: number;
  carbs_consumed?: number; carbs_goal?: number; fat_consumed?: number; fat_goal?: number;
  water_consumed: number; water_goal: number; entries: number; hour: number; calories_burned?: number;
  nutrition_score?: number; nom_name?: string;
};
export type NomState = {
  facialExpression: string; bodyState: string; accessories: string[]; animation: string; headline: string | null;
  message: string | null; priority: string; widgetState: string; moods: string[]; legacyState: string; voiceLines: string[];
  pace: { calories: PaceOut; protein: PaceOut; water: PaceOut; lateDay: boolean };
};
type PaceOut = { status: string; expected: number };

const addUnique = (acc: string[], items: string[]) => {
  for (const a of items) if (!acc.includes(a)) acc.push(a);
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** How much of a daily target is reasonable to have completed by this hour (an eating/hydration window, not midnight-to-midnight). */
export function expectedDayFraction(hour: number, startHour = 7.0, endHour = 21.0, floor = 0.08): number {
  const midpoint = hour + 0.5;
  if (midpoint <= startHour) return floor;
  if (midpoint >= endHour) return 1.0;
  return clamp((midpoint - startHour) / Math.max(endHour - startHour, 1.0), floor, 1.0);
}

type Pace = { fraction: number; expected: number; delta: number; tolerance: number; status: "behind" | "ahead" | "on_track" };
function pace(consumed: number, goal: number, hour: number, startHour: number, endHour: number, floor: number, goalTol: number, expectedTol: number): Pace {
  const fraction = expectedDayFraction(hour, startHour, endHour, floor);
  const expected = Math.max(0.0, goal * fraction);
  const tolerance = Math.max(goal * goalTol, expected * expectedTol);
  const delta = consumed - expected;
  const status = delta < -tolerance ? "behind" : delta > tolerance ? "ahead" : "on_track";
  return { fraction, expected, delta, tolerance, status };
}

export function getNomState(i: NomStateInput): NomState {
  const nomName = i.nom_name ?? "Nom";
  const caloriesBurned = i.calories_burned ?? 0;
  const moods = i.moods.filter(m => m in MOOD_RULES);
  const netCalories = Math.max(0.0, i.calories_consumed - caloriesBurned);
  const intakeOver = netCalories - i.calorie_goal;
  const calLeft = i.calorie_goal - i.calories_consumed + caloriesBurned;
  const proteinLeft = i.protein_goal - i.protein_consumed;

  const caloriePace = pace(netCalories, i.calorie_goal, i.hour, 7, 21, 0.08, 0.06, 0.28);
  const proteinPace = pace(i.protein_consumed, i.protein_goal, i.hour, 7, 21, 0.06, 0.10, 0.30);
  const waterPace = pace(i.water_consumed, i.water_goal, i.hour, 6, 22, 0.08, 0.12, 0.35);
  const mildOver = Math.max(100.0, i.calorie_goal * 0.05);
  const sleepyOver = Math.max(225.0, i.calorie_goal * 0.12);
  const lateDay = i.hour >= 20;

  let expression: string | null = null;
  let animation = "idle";
  let body = "normal";
  let priority = "general";
  const accessories: string[] = [];
  let headline: string | null = null;
  let message: string | null = null;
  // Array.prototype.sort is stable, like Python's sorted().
  const active = moods.map(m => ({ ...MOOD_RULES[m], id: m })).sort((a, b) => b.severity - a.severity);

  // 1. health layer
  const health = active.filter(r => r.layer === "health_state");
  if (health.length) {
    const top = health[0];
    expression = top.expression; animation = top.animation; priority = "health_state";
    for (const r of health) addUnique(accessories, r.accessories);
    message = MOOD_MESSAGES[top.id];
    headline = HEALTH_HEADLINES[top.id];
  }

  // 2. body layer. Small overages are tolerated; only a clearly larger overage becomes sleepy/full.
  const bodyMoods = active.filter(r => r.layer === "body_state");
  if (i.entries > 0 && intakeOver >= sleepyOver) {
    body = "full";
    if (!accessories.includes("zzz")) accessories.push("zzz");
    if (expression === null) {
      expression = "stuffed"; animation = "slow_idle"; priority = "body_state";
      headline = "Feeling full and sleepy...";
      message = `Your log is about ${pyRound(intakeOver)} kcal above today's target. ${nomName} is taking a rest. ` +
        "This is only a reaction to today's log, not a judgment or a change in your body or weight.";
    }
  } else if (i.entries > 0 && intakeOver >= mildOver) {
    body = "full";
    if (expression === null) {
      expression = "neutral"; animation = "slow_idle"; priority = "body_state";
      headline = "A little full...";
      message = `You're about ${pyRound(intakeOver)} kcal above today's target. That's a small part of one day, so no need to overcorrect.`;
    }
  } else if (bodyMoods.length) {
    const top = bodyMoods[0];
    body = top.body!;
    addUnique(accessories, top.accessories);
    if (expression === null) {
      expression = top.expression; animation = top.animation; priority = "body_state";
      headline = BODY_HEADLINES[top.id];
      message = MOOD_MESSAGES[top.id];
    }
  } else if (i.entries > 0 && i.hour >= 14 && caloriePace.status === "behind") {
    // Don't make breakfast look like a bad day. Hunger only starts to matter once enough of the day has passed.
    if (lateDay || netCalories < i.calorie_goal * 0.55) body = "slim";
    if (expression === null && (i.hour >= 18 || caloriePace.delta < -i.calorie_goal * 0.18)) {
      expression = "hungry"; priority = "body_state";
      if (!accessories.includes("food_cue")) accessories.push("food_cue");
      const expected = pyRound(caloriePace.expected);
      headline = "A little behind pace...";
      message = `Around this time, roughly ${expected} kcal would put you near your usual daily pace. ` +
        `You're at ${pyRound(netCalories)}, and there's still time for a meal or snack.`;
    }
  }

  // 3. hydration / protein use time-of-day pace rather than full-day completion.
  if ((i.entries > 0 || i.water_consumed > 0) && i.hour >= 12 && waterPace.status === "behind") {
    if (!accessories.includes("water_drop")) accessories.push("water_drop");
    if (expression === null) {
      expression = "thirsty"; priority = "hydration_state";
      const expected = pyRound(waterPace.expected);
      headline = "Time for water!";
      message = `You're at ${pyInt(i.water_consumed)} mL. Around ${expected} mL would keep you near pace right now, so a cup of water would help.`;
    }
  }
  if (i.entries > 0 && i.hour >= 13 && proteinPace.status === "behind") {
    if (!accessories.includes("protein")) accessories.push("protein");
    if (expression === null) {
      expression = "neutral"; priority = "macro_state";
      const expected = pyRound(proteinPace.expected);
      headline = "A little low on protein...";
      message = `You're at ${pyRound(i.protein_consumed)}g. Around ${expected}g would keep you near pace at this point, ` +
        "and there's still time to catch up with your next meal or snack.";
    }
  }

  // 4. general layer. During the day, judge pace; near the end of the day, judge the completed day.
  const positive = active.filter(r => r.layer === "general");
  if (expression === null) {
    if (i.entries === 0) {
      if (positive.length) {
        const top = positive[0];
        expression = top.expression; animation = top.animation;
        addUnique(accessories, top.accessories);
        headline = "Ready when you are!"; message = MOOD_MESSAGES[top.id];
      } else {
        expression = "neutral"; headline = "Ready when you are...";
        message = `Log your first meal and ${nomName} will start tracking your day.`;
      }
    } else if (lateDay) {
      const withinCalRange = Math.abs(calLeft) <= i.calorie_goal * 0.10;
      const proteinClose = i.protein_consumed >= i.protein_goal * 0.90;
      const waterClose = i.water_consumed >= i.water_goal * 0.85;
      if (withinCalRange && proteinClose && waterClose) {
        expression = "joyful"; animation = "celebrate"; headline = "Day complete!";
        message = "You finished the day in a solid range for calories, protein, and water. Nice consistency.";
        accessories.push("sparkles");
      } else if (withinCalRange && proteinClose) {
        expression = "happy"; animation = "bounce"; headline = "Solid finish!"; message = leftSentence(calLeft, proteinLeft);
      } else if (caloriePace.status === "behind") {
        expression = "neutral"; headline = "Still room to refuel...";
        message = `You have about ${Math.max(0, pyRound(calLeft))} kcal left today. If you're hungry, a balanced meal or snack can help close the gap.`;
      } else {
        expression = "neutral"; headline = "Day logged..."; message = leftSentence(calLeft, proteinLeft);
      }
    } else if (caloriePace.status === "ahead") {
      expression = "neutral"; headline = "Plenty fueled for now...";
      message = "You're ahead of your usual calorie pace for this time of day, but still within today's overall target. " +
        "You don't need to rush toward the full-day goal.";
    } else if (caloriePace.status === "on_track") {
      const proteinOk = proteinPace.status !== "behind" || i.hour < 13;
      const waterOk = waterPace.status !== "behind" || i.hour < 12;
      if (proteinOk && waterOk) {
        expression = "happy"; animation = "bounce"; headline = "Right on pace!";
        message = "Your calories, protein, and hydration are in a reasonable range for this point in the day.";
      } else {
        expression = "neutral"; headline = "On track so far...";
        message = "Your calorie pace looks good. Keep building the rest of the day one meal and drink at a time.";
      }
    } else { // behind, but not enough to trigger hunger above
      expression = i.hour < 15 ? "neutral" : "tired";
      animation = i.hour < 15 ? "idle" : "slow_idle";
      headline = i.hour < 13 ? "Good start!" : "A little behind pace...";
      message = "You don't need to have the whole day's calories eaten yet. " +
        "Keep logging normally and your target pace will adjust as the day goes on.";
    }
    if (positive.length && ["neutral", "tired", "happy"].includes(expression)) {
      const top = positive[0];
      // Positive self-reported mood can brighten Nom without hiding health/body warnings.
      if (priority === "general") { expression = top.expression; animation = top.animation; }
      addUnique(accessories, top.accessories);
    }
  } else if (positive.length) {
    for (const r of positive) addUnique(accessories, r.accessories);
  }

  const widgetState = expression === "stuffed" ? "full" : expression;
  let lines: string[] = [];
  for (const r of active) lines = lines.concat(VOICE_LINES[r.id] ?? []);
  if (!lines.length) lines = VOICE_LINES[expression]?.length ? VOICE_LINES[expression] : VOICE_LINES.neutral;
  let legacyState = LEGACY_STATE[expression] ?? "neutral";
  if (priority === "hydration_state") legacyState = "needs_hydration";
  else if (priority === "macro_state") legacyState = "needs_protein";
  else if (expression === "hungry" && accessories.includes("protein")) legacyState = "needs_protein"; // behind on calories and protein
  return {
    facialExpression: expression, bodyState: body, accessories, animation, headline, message, priority, widgetState, moods,
    legacyState, voiceLines: [...lines],
    pace: {
      calories: { status: caloriePace.status, expected: pyRound(caloriePace.expected) },
      protein: { status: proteinPace.status, expected: pyRound(proteinPace.expected) },
      water: { status: waterPace.status, expected: pyRound(waterPace.expected) },
      lateDay,
    },
  };
}

export function leftSentence(calLeftIn: number, proteinLeft: number): string {
  const calLeft = pyRound(calLeftIn);
  const p = pyRound(proteinLeft);
  if (calLeft < 0) return `You're ${Math.abs(calLeft)} kcal over your target today. One day doesn't define your progress.`;
  if (p <= 0) return `You've hit your protein goal and have ${calLeft} calories left.`;
  return `You have ${calLeft} calories left and still need about ${p}g of protein.`;
}
