// Daily feeling check-ins: standardized Nom mood taxonomy + free-text interpretation (keywords first, AI fallback).
// Ported from backend/mood.py; tables generated from the Python source.
import { log } from "./core";
import { aiJson } from "./ai";

/** Standardized internal states. Adding a mood = add a row here + a visual rule in nomState.MOOD_RULES. */
export const MOOD_OPTIONS: { id: string; label: string; icon: string }[] = [
  {"id": "sick", "label": "Sick", "icon": "thermometer-outline"},
  {"id": "low_energy", "label": "Tired", "icon": "moon-outline"},
  {"id": "energetic", "label": "Energetic", "icon": "flash-outline"},
  {"id": "sore", "label": "Sore", "icon": "bandage-outline"},
  {"id": "stressed", "label": "Stressed", "icon": "alert-circle-outline"},
  {"id": "happy", "label": "Happy", "icon": "happy-outline"},
  {"id": "sad", "label": "Sad", "icon": "sad-outline"},
  {"id": "bloated", "label": "Bloated", "icon": "ellipse-outline"},
  {"id": "hungry", "label": "Hungry", "icon": "fast-food-outline"},
  {"id": "full", "label": "Full", "icon": "pizza-outline"},
  {"id": "headache", "label": "Headache", "icon": "pulse-outline"},
  {"id": "great", "label": "Great", "icon": "sparkles-outline"},
  {"id": "unmotivated", "label": "Unmotivated", "icon": "battery-dead-outline"},
  {"id": "anxious", "label": "Anxious", "icon": "heart-half-outline"},
  {"id": "rested", "label": "Rested", "icon": "sunny-outline"},
];
export const MOOD_IDS = MOOD_OPTIONS.map(o => o.id);
export const MOOD_LABEL: Record<string, string> = Object.fromEntries(MOOD_OPTIONS.map(o => [o.id, o.label]));

const KEYWORDS: Record<string, string[]> = {
  "sick": ["sick", "ill", "flu", "cold", "fever", "nauseous", "nausea", "unwell", "cough", "sneez", "queasy", "throw up", "vomit", "under the weather"],
  "low_energy": ["tired", "exhausted", "sleepy", "drained", "fatigue", "worn out", "no energy", "low energy", "wiped", "drowsy", "lethargic", "didn't sleep", "didnt sleep"],
  "energetic": ["energetic", "energized", "pumped", "hyper", "full of energy", "lively", "wired", "ready to go"],
  "sore": ["sore", "achy", "aching", "stiff", "muscle pain", "cramp", "tight muscles", "doms"],
  "stressed": ["stress", "overwhelmed", "pressure", "frazzled", "burnt out", "burned out", "tense"],
  "happy": ["happy", "good mood", "cheerful", "glad", "joyful", "content", "upbeat", "smiling"],
  "sad": ["sad", "down", "blue", "depressed", "gloomy", "lonely", "cry", "upset", "low mood", "heartbroken"],
  "bloated": ["bloat", "puffy", "gassy", "swollen"],
  "hungry": ["hungry", "starving", "famished", "craving", "peckish", "ravenous"],
  "full": ["stuffed", "too full", "overate", "over ate", "ate too much", "so full", "very full"],
  "headache": ["headache", "migraine", "head hurts", "head is pounding"],
  "great": ["great", "amazing", "fantastic", "awesome", "excellent", "wonderful", "on top of the world", "best"],
  "unmotivated": ["unmotivated", "lazy", "can't be bothered", "cant be bothered", "no motivation", "meh", "sluggish", "procrastinat"],
  "anxious": ["anxious", "anxiety", "nervous", "worried", "on edge", "panicky", "uneasy", "jittery"],
  "rested": ["rested", "refreshed", "slept well", "well rested", "recharged", "good sleep"],
};

export const MOOD_AI_SYSTEM = "You convert a short note about how someone feels today into standardized state ids. Allowed ids: sick, low_energy, energetic, sore, stressed, happy, sad, bloated, hungry, full, headache, great, unmotivated, anxious, rested. Pick 1-3 that best match. Never add medical interpretation. Respond ONLY with JSON: {\"states\": [\"id\", ...]}. If nothing matches, return {\"states\": []}.";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function interpretKeywords(text: string): string[] {
  const t = " " + text.toLowerCase().replace(/\s+/g, " ") + " ";
  const found: string[] = [];
  for (const [state, words] of Object.entries(KEYWORDS)) if (words.some(w => t.includes(w))) found.push(state);
  // "not tired" style negations remove the state
  for (const state of [...found]) {
    for (const w of KEYWORDS[state]) {
      if (new RegExp(`\\b(not|no longer|isn't|isnt|aren't|arent|never)\\s+(so |very |that |really )?${escapeRe(w)}`).test(t)) {
        found.splice(found.indexOf(state), 1);
        break;
      }
    }
  }
  return found;
}

/** Returns [states, method]. Keyword mapping first; a small AI call only when nothing matched. */
export async function interpretText(text: string | null | undefined, allowAi: () => Promise<boolean> = async () => true): Promise<[string[], string]> {
  const s = (text ?? "").trim();
  if (!s) return [[], "none"];
  const states = interpretKeywords(s);
  if (states.length) return [states, "keywords"];
  if (!(await allowAi().catch(() => false))) return [[], "unmatched"];
  try {
    const parsed = await aiJson(MOOD_AI_SYSTEM, [...s].slice(0, 400).join(""), { model: "gpt-5.4-mini" });
    const raw = Array.isArray(parsed?.states) ? parsed.states : [];
    return [raw.filter((x: unknown) => typeof x === "string" && MOOD_IDS.includes(x)).slice(0, 3), "ai"];
  } catch (e) {
    log.warn("mood AI interpretation failed:", e); // AI is best-effort; the free text is still saved
    return [[], "unmatched"];
  }
}

export function normalizeStates(states: unknown[] | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of states ?? []) {
    const s = String(raw).trim().toLowerCase();
    if (MOOD_IDS.includes(s) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 6);
}
