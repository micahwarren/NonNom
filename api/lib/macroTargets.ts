// Transparent adult macro planning, not an AI-generated or medical prescription. Ported from backend/macro_targets.py.
// Evidence informs the ranges; goal-weight selection and the exact point within a range are disclosed app conventions.
import { pyRound } from "./core";
import { pyFixed, pyG } from "./pyfmt";
import { computeTargets } from "./nutrition";

export const SOURCES = [
  { id: "dri", title: "National Academies: adult macro ranges and carbohydrate RDA", url: "https://doi.org/10.17226/10490" },
  { id: "issn", title: "ISSN position stand: protein and exercise (2017)", url: "https://doi.org/10.1186/s12970-017-0177-8" },
  { id: "leidy", title: "Leidy et al.: protein in weight loss and maintenance (2015)", url: "https://pubmed.ncbi.nlm.nih.gov/25926512/" },
  { id: "mifflin", title: "Mifflin–St Jeor: resting energy expenditure equation (1990)", url: "https://pubmed.ncbi.nlm.nih.gov/2305711/" },
];

/** The Python code raised ValueError; routes turn this into a 400 with the message. */
export class MacroInputError extends Error {}

export function recommendMacros(profile: Record<string, any>, calories: number) {
  if (profile.age != null && profile.age < 18)
    throw new MacroInputError("Automatic macro estimates use adult research. Under 18, use targets from a qualified clinician in manual mode.");
  const weight = Number(profile.weight_kg || 0);
  if (!(weight > 0)) throw new MacroInputError("Add your current weight in Edit Goal before using automatic macros.");
  if (!(calories >= 1000 && calories <= 6000)) throw new MacroInputError("Enter a calorie goal between 1,000 and 6,000 kcal.");
  const goal = profile.goal || "maintain";
  // 0.85–1.0 g protein per POUND of desired body weight (goal weight when set, else current); 1.0 g/lb when active.
  const useGoal = Boolean(profile.goal_weight_kg);
  const reference = useGoal ? Number(profile.goal_weight_kg) : weight;
  const active = ["moderate", "active", "very_active"].includes(profile.activity_level);
  const factor = (active ? 1.0 : 0.85) * 2.20462; // g per kg equivalent
  const baselineProtein = reference * factor;
  // A stable protein ENERGY SHARE from the profile-derived plan (not the last saved calorie target).
  const baselineCalories = computeTargets(profile).calories;
  const proteinShare = Math.min(0.4, Math.max(0.1, (baselineProtein * 4) / baselineCalories));
  const desiredProtein = (calories * proteinShare) / 4;

  const minFat = Math.ceil((calories * 0.2) / 9);
  const carbEnergy = Math.max(520, calories * 0.45);
  const maxProtein = Math.floor(Math.min(400, (calories * 0.4) / 4, (calories - 9 * minFat - carbEnergy) / 4));
  const minProtein = Math.ceil((calories * 0.1) / 4);
  const protein = Math.min(maxProtein, Math.max(minProtein, pyRound(desiredProtein)));
  const maxFat = Math.floor(Math.min((calories * 0.35) / 9, (calories - 4 * protein - carbEnergy) / 9));
  const fat = Math.max(minFat, Math.min(maxFat, pyRound((calories * 0.3) / 9)));
  const carbs = pyRound((calories - 4 * protein - 9 * fat) / 4);
  const energy = 4 * protein + 4 * carbs + 9 * fat;
  const warnings: string[] = [];
  if (!profile.height_cm || !profile.age)
    warnings.push("Your profile calorie estimate uses default height or age because those details are missing. Complete Edit Goal for a more personalized calculation.");
  if (calories < (profile.sex === "male" ? 1500 : 1200))
    warnings.push("This is a low calorie goal. Check its suitability with a registered dietitian or clinician before following it.");
  if (protein < desiredProtein - 1)
    warnings.push("The calorie and carbohydrate safeguards limit the scaled protein target. Review a low intake or demanding training plan with a dietitian rather than cutting calories further.");
  if (protein < weight * 0.8)
    warnings.push("This scaled protein target is below the general adult 0.8 g/kg reference based on your current weight. Your calorie goal needs individualized review before following this plan.");
  const diet = String(profile.diet || "").toLowerCase();
  if (["keto", "low carb", "low-carb"].some(term => diet.includes(term)))
    warnings.push("Automatic mode uses balanced adult macro ranges, not a ketogenic or therapeutic diet. Use clinician-provided targets in manual mode if needed.");
  const pct = pyFixed(proteinShare * 100, 2);
  const rationale = [
    `Planning weight: ${pyG(reference)} kg (${useGoal ? "your target weight" : "your current weight"}). Goal weight is an app planning convention; the cited research generally uses body weight.`,
    `The weight-based baseline is ${pyG(factor)} g/kg × ${pyG(reference)} kg = ${pyFixed(baselineProtein, 1)} g. This app-selected starting factor is within ${active ? "ISSN’s 1.4–2.0 g/kg range for exercising adults" : "the 1.2–1.6 g/kg range discussed by Leidy et al. for weight management"}; it is not a uniquely optimal dose.`,
    `Your profile-derived calorie baseline is ${baselineCalories} kcal, using the existing Mifflin–St Jeor/activity/goal estimate. Protein energy share = baseline protein × 4 ÷ baseline calories, bounded to the adult 10–35% range: ${pct}%.`,
    `At ${calories} kcal, protein = ${calories} × ${pct}% ÷ 4, giving ${protein} g after rounding and nutrition safeguards (the calculation uses the unrounded percentage). Protein now scales with calorie edits. This is a macro-budget choice, not a claim that biological protein needs change proportionally; tiny edits may round to the same gram.`,
    `Fat starts at 30% of energy, then adjusts within 20–35% to reserve carbohydrate: ${fat} g fat and ${carbs} g carbs. Carbs target the remaining energy within 45–65%, with at least 130 g/day.`,
    `Energy check: protein × 4 + carbs × 4 + fat × 9 = ${energy} kcal (small differences from ${calories} kcal are gram-rounding). These are general adult planning estimates, not a medical prescription.`,
  ];
  return {
    calories, protein_g: protein, carbs_g: carbs, fat_g: fat, rationale, sources: SOURCES, warnings,
    reference_weight_kg: reference, protein_g_per_kg: factor, macro_calories: energy,
    baseline_calories: baselineCalories, baseline_protein_g: pyRound(baselineProtein, 1),
    protein_energy_percent: pyRound(proteinShare * 100, 2),
  };
}
