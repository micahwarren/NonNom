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

test("getNomState matches nom_state.get_nom_state", () => {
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
      assert.equal(nutritionScore(s.calories_in, s.calories_burned, s.protein_g, s.water_ml, s.entries, s.targets), s.nutrition_score);
      assert.equal(dayLabel(s, s.targets), s.day_label);
    }
    assert.equal(progressValue(c.after), c.pv);
    const r = reactionFor(c.before, c.after, c.kind);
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
