// Validate AI meal estimates before they can be displayed, saved or logged. Ported from backend/meal_suggestions.py,
// including the pydantic MealSuggestion rules (lengths count Unicode code points, like Python).
import { pyRound } from "./core";

/** Python raised ValueError / TypeError / pydantic ValidationError; callers catch this one class. */
export class MealSuggestionError extends Error {}
const fail = (msg: string): never => {
  throw new MealSuggestionError(msg);
};

const cpLen = (s: string) => [...s].length;
const cpSlice = (s: string, n: number) => [...s].slice(0, n).join("");
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export function numeric(value: unknown): number {
  if (isObj(value)) value = "value" in value ? value.value : value.amount;
  if (typeof value === "boolean" || value == null) fail("Nutrition value is missing");
  if (typeof value === "string") {
    const m = value.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*(?:g|grams?|kcal|calories?)?\s*$/i);
    if (!m) fail("Nutrition value is not numeric");
    value = m![1];
  }
  if (typeof value !== "number" && typeof value !== "string") fail("Nutrition value is not numeric"); // float(list) → TypeError
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0) fail("Nutrition value must be finite and non-negative");
  return result;
}

function str(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== "string") fail(`${field} should be a valid string`);
  const n = cpLen(v as string);
  if (n < min || n > max) fail(`${field} has an invalid length`);
  return v as string;
}
function bounded(v: number, field: string, lo: number, hi: number, loExclusive = false) {
  if (!Number.isFinite(v) || (loExclusive ? v <= lo : v < lo) || v > hi) fail(`${field} is out of range`);
  return v;
}
/** pydantic int (lax): ints, integral floats, integer strings (surrounding whitespace allowed), booleans. */
function pydInt(v: unknown, field: string): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\s*[+-]?\d+(\.0*)?\s*$/.test(v)) return Math.trunc(Number(v.trim()));
  return fail(`${field} should be a valid integer`);
}

export type MealSuggestion = {
  name: string; description: string; reason: string; calories: number; protein_g: number; carbs_g: number; fat_g: number;
  servings: number; ingredients: { item: string; amount: string }[]; recipe: string[];
};

/** MealSuggestion.model_validate(...).model_dump() */
export function validateMealSuggestion(d: Record<string, any>): MealSuggestion {
  const name = str(d.name, "name", 1, 80);
  const description = "description" in d ? str(d.description, "description", 0, 160) : "";
  const reason = "reason" in d ? str(d.reason, "reason", 0, 160) : "";
  const calories = bounded(d.calories, "calories", 0, 5000, true);
  const protein_g = bounded(d.protein_g, "protein_g", 0, 500);
  const carbs_g = bounded(d.carbs_g, "carbs_g", 0, 1000);
  const fat_g = bounded(d.fat_g, "fat_g", 0, 500);
  const servings = "servings" in d ? pydInt(d.servings, "servings") : 1;
  if (servings < 1 || servings > 20) fail("servings is out of range");
  if (!Array.isArray(d.ingredients) || d.ingredients.length < 1 || d.ingredients.length > 12) fail("ingredients must have 1-12 items");
  const ingredients = (d.ingredients as any[]).map(i => {
    if (!isObj(i)) fail("Invalid ingredient");
    return { item: str(i.item, "ingredient item", 1, 80), amount: str(i.amount, "ingredient amount", 1, 60) };
  });
  if (!Array.isArray(d.recipe) || d.recipe.length < 1 || d.recipe.length > 8) fail("recipe must have 1-8 steps");
  const recipe = (d.recipe as unknown[]).map(s => str(s, "recipe step", 0, Infinity));
  const energy = 4 * protein_g + 4 * carbs_g + 9 * fat_g;
  if (energy <= 0) fail("A meal cannot have all-zero macros");
  if (Math.abs(calories - energy) > Math.max(80, energy * 0.35)) fail("Calories do not agree with the supplied macros");
  return { name, description, reason, calories, protein_g, carbs_g, fat_g, servings, ingredients, recipe };
}

const ALIASES: [keyof MealSuggestion, string[]][] = [
  ["protein_g", ["protein_g", "protein"]],
  ["carbs_g", ["carbs_g", "carbs", "carbohydrates_g", "carbohydrates"]],
  ["fat_g", ["fat_g", "fat", "fats"]],
  ["calories", ["calories", "kcal", "energy_kcal"]],
];

/** Python str.strip(chars). */
const stripChars = (s: string, chars: string) => {
  const a = [...s];
  let i = 0;
  let j = a.length;
  while (i < j && chars.includes(a[i])) i++;
  while (j > i && chars.includes(a[j - 1])) j--;
  return a.slice(i, j).join("");
};
/** Python str() for the values the AI can send. */
const pyStr = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : typeof v === "boolean" ? (v ? "True" : "False") : JSON.stringify(v));

export function cleanSuggestions(parsed: unknown): MealSuggestion[] {
  const raw = isObj(parsed) ? parsed.suggestions : undefined;
  if (!Array.isArray(raw) || !raw.length) fail("No meal suggestions returned");
  const result: MealSuggestion[] = [];
  for (const item of (raw as unknown[]).slice(0, 3)) {
    if (!isObj(item)) fail("Invalid suggestion");
    const it = item as Record<string, any>;
    const sources: Record<string, any>[] = [it];
    for (const key of ["nutrition_per_serving", "per_serving", "nutrition", "macros"]) {
      const nested = it[key];
      if (isObj(nested)) {
        sources.push(nested);
        if (isObj(nested.per_serving)) sources.push(nested.per_serving);
      }
    }
    const values: Record<string, number> = {};
    for (const [key, names] of ALIASES) {
      let value: unknown = null;
      outer: for (const src of sources) for (const n of names) if (src[n] != null) { value = src[n]; break outer; }
      if (key === "calories" && value == null) values[key] = 4 * values.protein_g + 4 * values.carbs_g + 9 * values.fat_g;
      else values[key] = numeric(value);
    }
    const ingredients: { item: string; amount: string }[] = [];
    const ings = it.ingredients || [];
    if (!Array.isArray(ings) && typeof ings !== "string") fail("Ingredients require measured quantities");
    for (const ingredient of ings as unknown[]) {
      if (!isObj(ingredient)) fail("Ingredients require measured quantities");
      const ing = ingredient as Record<string, any>;
      let name = pyStr(ing.item || "").trim();
      const amount = pyStr(ing.amount || "").trim();
      if (amount && name.toLowerCase().startsWith(amount.toLowerCase())) name = stripChars([...name].slice(cpLen(amount)).join(""), " ,-–");
      ingredients.push({ item: cpSlice(name, 80), amount: cpSlice(amount, 60) });
    }
    const meal = validateMealSuggestion({ ...it, ...values, ingredients });
    meal.calories = pyRound(meal.calories);
    meal.protein_g = pyRound(meal.protein_g, 1);
    meal.carbs_g = pyRound(meal.carbs_g, 1);
    meal.fat_g = pyRound(meal.fat_g, 1);
    if (meal.calories <= 0) fail("Meal estimate rounds to zero calories");
    result.push(meal);
  }
  return result;
}
