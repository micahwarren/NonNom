// Parity: the TypeScript port must produce exactly what the original Python produced for the same inputs.
// Fixtures come from tests/fixtures/gen_parity.py (runs backend/*.py); regenerate after changing either side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pyRound } from "../lib/core";
import { pyFixed, pyG } from "../lib/pyfmt";
import { getNomState } from "../lib/nomState";
import { computeTargets, nutritionScore, dayLabel, equippedFor, userTargets } from "../lib/nutrition";
import { recommendMacros, MacroInputError } from "../lib/macroTargets";
import { cleanSuggestions, MealSuggestionError } from "../lib/mealSuggestions";
import { interpretKeywords, normalizeStates } from "../lib/mood";
import { progressValue, reactionFor } from "../lib/buddyReactions";
import { acceptanceStatus, TERMS_VERSION, LEGAL_DOCS } from "../lib/legalDocs";

const F = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
/** Key order matters to clients that diff JSON; compare it as well as values. */
const keys = (o: unknown): unknown => (Array.isArray(o) ? o.map(keys) : o && typeof o === "object" ? Object.entries(o).map(([k, v]) => [k, keys(v)]) : o);
const same = (actual: unknown, expected: unknown, msg?: string) => assert.deepStrictEqual(keys(actual), keys(expected), msg);

test("rounding and number formatting match Python", () => {
  for (const c of F.fmt) {
    const m = `x=${c.x}`;
    assert.equal(pyRound(c.x), c.r0, m);
    assert.equal(pyRound(c.x, 1), c.r1, m);
    assert.equal(pyRound(c.x, 2), c.r2, m);
    assert.equal(pyRound(c.x, 3), c.r3, m);
    assert.equal(pyFixed(c.x, 1), c.f1, m);
    assert.equal(pyFixed(c.x, 2), c.f2, m);
    assert.equal(pyG(c.x), c.g, m);
    assert.equal(pyG(c.x, 2), c.g2, m);
  }
});

test("getNomState matches nom_state.get_nom_state (time-aware pace included)", () => {
  assert.ok(F.nom_state.every((c: any) => "pace" in c.out));
  for (const c of F.nom_state) same(getNomState(c.in), c.out, JSON.stringify(c.in));
});

test("computeTargets matches nutrition.compute_targets", () => {
  for (const c of F.targets) same(computeTargets(c.in), c.out, JSON.stringify(c.in));
});

test("recommendMacros matches macro_targets.recommend_macros (including errors)", () => {
  let errors = 0;
  for (const c of F.macros) {
    const [p, cal] = c.in;
    if (c.error) {
      errors++;
      assert.throws(() => recommendMacros(p, cal), (e: Error) => e instanceof MacroInputError && e.message === c.error, JSON.stringify(c.in));
    } else same(recommendMacros(p, cal), c.out, JSON.stringify(c.in));
  }
  assert.ok(errors > 0 && errors < F.macros.length);
});

test("cleanSuggestions matches meal_suggestions.clean_suggestions", () => {
  for (const c of F.suggestions) {
    if (c.error) assert.throws(() => cleanSuggestions(c.in), MealSuggestionError, JSON.stringify(c.in));
    else same(cleanSuggestions(c.in), c.out, JSON.stringify(c.in));
  }
});

test("mood keyword interpretation and normalization", () => {
  for (const c of F.mood_keywords) assert.deepEqual(interpretKeywords(c.in), c.out, c.in);
  for (const c of F.normalize) assert.deepEqual(normalizeStates(c.in), c.out);
});

test("nutrition score, day label and Buddy reactions", () => {
  for (const c of F.reactions) {
    for (const s of [c.before, c.after]) {
      assert.equal(nutritionScore(s.calories_in, s.exercise_adjustment, s.protein_g, s.water_ml, s.entries, s.targets), s.nutrition_score);
      assert.equal(dayLabel(s, s.targets), s.day_label);
    }
    assert.equal(progressValue(c.after, c.hour), c.pv);
    const r = reactionFor(c.before, c.after, c.kind, c.hour);
    assert.equal(r.direction, c.direction);
    assert.equal(r.message, c.message);
    assert.equal(r.change, c.change);
    assert.match(r.id, /^[0-9a-f]{32}$/);
  }
});

test("equipped cosmetics and user targets", () => {
  for (const c of F.users) {
    same(equippedFor(c.in), c.equipped, JSON.stringify(c.in));
    same(userTargets(c.in), c.targets, JSON.stringify(c.in));
  }
});

test("legal acceptance status", () => {
  assert.equal(LEGAL_DOCS.terms.version, TERMS_VERSION);
  const cur = { terms_version: TERMS_VERSION, privacy_version: TERMS_VERSION, accepted_at: new Date("2026-06-02T10:00:00.5Z") };
  same(acceptanceStatus({ legal_acceptance: cur }), {
    terms_version: TERMS_VERSION, privacy_version: TERMS_VERSION, accepted_at: "2026-06-02T10:00:00.500000+00:00",
    current_terms_version: TERMS_VERSION, current_privacy_version: TERMS_VERSION, update_required: false,
  });
  assert.equal(acceptanceStatus({}).update_required, true);
  assert.equal(acceptanceStatus({}).accepted_at, null);
});

test("cleanBrand drops Open Food Facts tags", async () => {
  const { cleanBrand } = await import("../lib/foodProviders");
  assert.equal(cleanBrand("xx:old-el-paso"), "Old El Paso");
  assert.equal(cleanBrand("xx:Coles PERFORM, Coles"), "Coles PERFORM");
  assert.equal(cleanBrand("Kraft Heinz"), "Kraft Heinz");
  assert.equal(cleanBrand(""), null);
});

test("exercise MET estimates match exercise_met.py", async () => {
  const em = await import("../lib/exerciseMet");
  for (const c of F.exercise.resolve) {
    const [a, w] = c.in;
    const r = em.resolve(a, w);
    assert.deepEqual(r, c.out, JSON.stringify(c.in));
    assert.equal(em.displayName(r[0], r[1]), c.display, JSON.stringify(c.in));
  }
  same(em.catalog(), F.exercise.catalog);
  for (const c of F.exercise.pace) assert.equal(em.intensityFromPace(c.in[0], c.in[1], c.in[2]), c.out, JSON.stringify(c.in));
  for (const c of F.exercise.kcal) assert.equal(em.caloriesBurned(c.in[0], c.in[1], c.in[2]), c.out, JSON.stringify(c.in));
});

test("food database helpers match routes_food.py (barcodes, servings, portions)", async () => {
  const fp = await import("../lib/foodProviders");
  const { mealTitle, ingredientTotals } = await import("../lib/routes/food");
  for (const c of F.food.variants) {
    assert.deepEqual(fp.barcodeVariants(c.in), c.out, c.in);
    assert.equal(fp.plausibleBarcode(c.in), c.plausible, c.in);
  }
  for (const c of F.food.usda_serving) assert.deepEqual(fp.usdaServing(c.in), c.out, JSON.stringify(c.in));
  for (const c of F.food.off_serving) assert.deepEqual(fp.offServing(c.in[0], c.in[1]), c.out, JSON.stringify(c.in));
  for (const c of F.food.portion_label) assert.equal(fp.portionLabel(c.in), c.out, JSON.stringify(c.in));
  for (const c of F.food.usda_portions) same(fp.usdaPortions(c.in[0], c.in[1]), c.out);
  same(F.food.default_portion, [fp.defaultPortion(fp.usdaPortions({ foodPortions: F.food.usda_portions[0].in[0].foodPortions })), fp.defaultPortion([])]);
  for (const c of F.food.real_name) assert.equal(fp.realName(...c.in), c.out, JSON.stringify(c.in));
  for (const c of F.food.meal_title) assert.equal(mealTitle(c.in[0], c.in[1].map((name: string) => ({ name }))), c.out);
  for (const c of F.food.ingredient_totals) same(ingredientTotals(c.in), c.out);
});

test("RevenueCat entitlement parsing matches subscriptions.parse_entitlement", async () => {
  const { parseEntitlement } = await import("../lib/routes/billing");
  const now = new Date("2026-12-08T20:00:00Z");
  const iso = (d: Date | null) => (d ? d.toISOString().replace(".000Z", "+00:00").replace("T", " ") : null);
  for (const c of F.entitlements) {
    const [payload, sandboxAllowed] = c.in;
    if (c.error) { assert.throws(() => parseEntitlement(payload, now, sandboxAllowed), JSON.stringify(c.in)); continue; }
    const r = parseEntitlement(payload, now, sandboxAllowed);
    assert.deepEqual([r.premium, iso(r.expires_at), r.sandbox], c.out.raw, JSON.stringify(c.in));
  }
});

test("isPremium: bounded grace, never past the store expiry, sandbox refused unless allowed", async () => {
  const { isPremium, inPremiumGrace } = await import("../lib/aiUsage");
  const now = new Date("2026-12-08T20:00:00Z");
  const h = (n: number) => new Date(now.getTime() + n * 3_600_000);
  const saved = { key: process.env.REVENUECAT_SECRET_API_KEY, sb: process.env.REVENUECAT_ALLOW_SANDBOX };
  try {
    delete process.env.REVENUECAT_SECRET_API_KEY;
    assert.equal(isPremium({ plan: "premium" }, now), true); // webhook-only mode trusts the stored plan...
    assert.equal(isPremium({ plan: "premium", entitlement_expires_at: h(-1) }, now), false); // ...until its known expiry
    assert.equal(isPremium({ plan: "free" }, now), false);
    process.env.REVENUECAT_SECRET_API_KEY = "sk_test";
    const u = { plan: "premium", entitlement_verified_at: h(-71), entitlement_expires_at: h(24) };
    assert.equal(isPremium(u, now), true);
    assert.equal(isPremium({ ...u, entitlement_verified_at: h(-73) }, now), false); // 72 h grace without a successful check
    assert.equal(isPremium({ ...u, entitlement_expires_at: h(-0.1) }, now), false);
    assert.equal(inPremiumGrace({ ...u, entitlement_retry_after: h(0) }, now), true);
    assert.equal(inPremiumGrace({ ...u, entitlement_verified_at: h(0) }, now), false);
    assert.equal(isPremium({ ...u, entitlement_sandbox: true }, now), false);
    process.env.REVENUECAT_ALLOW_SANDBOX = "true";
    assert.equal(isPremium({ ...u, entitlement_sandbox: true }, now), true);
  } finally {
    if (saved.key === undefined) delete process.env.REVENUECAT_SECRET_API_KEY; else process.env.REVENUECAT_SECRET_API_KEY = saved.key;
    if (saved.sb === undefined) delete process.env.REVENUECAT_ALLOW_SANDBOX; else process.env.REVENUECAT_ALLOW_SANDBOX = saved.sb;
  }
});
