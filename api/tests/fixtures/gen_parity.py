"""Regenerates parity.json: runs the ORIGINAL Python logic (backend/) on seeded random inputs.
tests/parity.test.ts feeds the same inputs to the TypeScript port and expects identical output.
Run from the repo root:  MONGO_URL=x DB_NAME=x JWT_SECRET_KEY=x python3 api/tests/fixtures/gen_parity.py
"""
import json, math, os, random, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../../backend"))
for k in ("MONGO_URL", "DB_NAME", "JWT_SECRET_KEY"):
    os.environ.setdefault(k, "x")
from nom_state import get_nom_state, MOOD_RULES
from nutrition import compute_targets, nutrition_score, day_label, equipped_for, user_targets, COSMETICS
from macro_targets import recommend_macros
from meal_suggestions import clean_suggestions
from mood import interpret_keywords, normalize_states, MOOD_IDS
from buddy_reactions import progress_value, reaction_for

R = random.Random(20261208)
out = {}

def rnd(lo, hi, nd=None):
    v = R.uniform(lo, hi)
    return round(v, nd) if nd is not None else v

# --- formatting / rounding ---
floats = [0.5, 1.5, 2.5, -2.5, 2.675, 0.125, 1.005, 2.25, 9.995, 99.95, 0.0001234, 123456789.0, 1e-7, 2.0, 1.375]
floats += [rnd(-5000, 5000) for _ in range(150)] + [rnd(0, 10, 3) for _ in range(100)] + [R.randint(0, 4000) / 8 for _ in range(60)]
out["fmt"] = [{"x": x, "r0": round(x), "r1": round(x, 1), "r2": round(x, 2), "r3": round(x, 3), "f1": f"{x:.1f}", "f2": f"{x:.2f}",
               "g": f"{x:g}", "g2": f"{x:.2g}"} for x in floats]

# --- nom state ---
moods = list(MOOD_RULES) + ["bogus"]
cases = []
for i in range(400):
    args = dict(moods=R.sample(moods, R.choice([0, 0, 1, 1, 2, 3])), calories_consumed=rnd(0, 3500, R.choice([0, 1, 3])),
                calorie_goal=R.choice([1500, 2000, 2400, 1800]), protein_consumed=rnd(0, 200, 1), protein_goal=R.choice([100, 150, 180]),
                carbs_consumed=rnd(0, 300), carbs_goal=225, fat_consumed=rnd(0, 100), fat_goal=65,
                water_consumed=R.choice([0, 250, 500, 1000, 2000, 3000]), water_goal=R.choice([2000, 2500]),
                entries=R.choice([0, 0, 1, 2, 3, 5]), hour=R.randint(0, 23), calories_burned=R.choice([0, 0, 150, 400]),
                nutrition_score=R.randint(0, 100), nom_name=R.choice(["Nom", "Biscuit"]))
    cases.append({"in": args, "out": get_nom_state(**args)})
out["nom_state"] = cases

# --- targets ---
def profile():
    p = {}
    for k, gen in [("weight_kg", lambda: rnd(40, 160, R.choice([0, 1]))), ("height_cm", lambda: rnd(140, 210, 1)), ("age", lambda: R.randint(14, 80)),
                   ("sex", lambda: R.choice(["male", "female", "other"])), ("goal", lambda: R.choice(["lose", "gain", "maintain", "improve"])),
                   ("pace_lb_per_week", lambda: R.choice([0.5, 1, 1.5, 2])), ("activity_level", lambda: R.choice(list(["sedentary", "light", "moderate", "active", "very_active", "weird"]))),
                   ("goal_weight_kg", lambda: rnd(45, 120, 1)), ("diet", lambda: R.choice(["", "keto", "Low-Carb", "vegan"]))]:
        if R.random() < 0.85:
            p[k] = gen()
    return p
out["targets"] = [{"in": p, "out": compute_targets(p)} for p in (profile() for _ in range(300))]

macros = []
for i in range(300):
    p, cal = profile(), R.choice([900, 1000, 1200, 1500, 1800, 2000, 2350, 2800, 3500, 6000, 6500, R.randint(1000, 4000)])
    try:
        macros.append({"in": [p, cal], "out": recommend_macros(p, cal)})
    except ValueError as e:
        macros.append({"in": [p, cal], "error": str(e)})
out["macros"] = macros

# --- meal suggestions ---
def meal(**kw):
    m = {"name": "Chicken bowl", "description": "Rice, chicken, greens", "reason": "High protein", "calories": 550, "protein_g": 45,
         "carbs_g": 55, "fat_g": 14, "servings": 1, "ingredients": [{"item": "chicken breast", "amount": "150 g"}], "recipe": ["Cook", "Serve"]}
    m.update(kw)
    return m
sugg_inputs = [
    {"suggestions": [meal()]},
    {"suggestions": [meal(), meal(name="Oats", calories="420 kcal", protein_g="20g", carbs_g="60 grams", fat_g=10.04, servings="2")]},
    {"suggestions": [meal(calories=None, protein_g=None, protein=30, carbs_g=None, macros={"carbs": 40, "per_serving": {"fat": 9.96}}, fat_g=None)]},
    {"suggestions": [meal(nutrition_per_serving={"calories": {"value": 500}, "protein_g": {"amount": "40"}})]},
    {"suggestions": [meal(ingredients=[{"item": "150 g chicken breast", "amount": "150 g"}, {"item": "2 cups - rice", "amount": "2 cups"}])]},
    {"suggestions": [meal(calories=1500)]},  # energy mismatch
    {"suggestions": [meal(protein_g=0, carbs_g=0, fat_g=0, calories=10)]},
    {"suggestions": [meal(protein_g=-1)]},
    {"suggestions": [meal(protein_g=True)]},
    {"suggestions": [meal(protein_g="lots")]},
    {"suggestions": [meal(servings=2.5)]},
    {"suggestions": [meal(servings=0)]},
    {"suggestions": [meal(servings=True)]},
    {"suggestions": [meal(name="")]},
    {"suggestions": [meal(name="x" * 81)]},
    {"suggestions": [meal(description="d" * 161)]},
    {"suggestions": [meal(description=None)]},
    {"suggestions": [meal(ingredients=[])]},
    {"suggestions": [meal(ingredients=["chicken"])]},
    {"suggestions": [meal(ingredients=[{"item": "", "amount": "1"}])]},
    {"suggestions": [meal(recipe=[])]},
    {"suggestions": [meal(recipe=[1])]},
    {"suggestions": [meal(extra="dropped", calories=549.5, protein_g=45.25, fat_g=14.05)]},
    {"suggestions": [meal(), meal(), meal(), meal(name="fourth ignored")]},
    {"suggestions": []}, {"nope": 1}, [], {"suggestions": ["x"]},
    {"suggestions": [meal(calories=0.4, protein_g=0.05, carbs_g=0, fat_g=0)]},
]
sugg = []
for s in sugg_inputs:
    try:
        sugg.append({"in": s, "out": clean_suggestions(s)})
    except (ValueError, TypeError, KeyError):
        sugg.append({"in": s, "error": True})
out["suggestions"] = sugg

# --- mood text ---
phrases = ["I'm so tired today", "not tired at all, feeling great", "Feeling sick and bloated", "no longer sore", "isn't hungry", "Stressed   and\tanxious",
           "slept well, refreshed!", "meh", "head hurts", "I am not really happy", "feeling blue but not sad", "", "on top of the world", "didn't sleep", "Skilled cook"]
out["mood_keywords"] = [{"in": p, "out": interpret_keywords(p)} for p in phrases]
out["normalize"] = [{"in": s, "out": normalize_states(s)} for s in [None, [], ["Sick", " sick ", "HAPPY", "bogus", "sad", "sore", "full", "hungry", "great", "rested"], [1, "tired"]]]

# --- score / label / reactions / equipped ---
def summary(t=None):
    t = t or {"calories": R.choice([1800, 2000, 2400]), "protein_g": 150, "carbs_g": 225, "fat_g": 65, "water_ml": 2500}
    s = {"date": "2026-12-08", "calories_in": rnd(0, 3000, 3), "calories_burned": R.choice([0, 200]), "protein_g": rnd(0, 200, 3), "carbs_g": rnd(0, 300, 3),
         "fat_g": rnd(0, 100, 3), "water_ml": R.choice([0, 500, 2500, 3000]), "entries": R.choice([0, 1, 2, 4]), "targets": t}
    s["nutrition_score"] = nutrition_score(s["calories_in"], s["calories_burned"], s["protein_g"], s["water_ml"], s["entries"], t)
    s["day_label"] = day_label(s, t)
    return s
pairs = []
for _ in range(150):
    a = summary()
    b = summary(a["targets"])
    kind = R.choice(["food", "water", "weight", "exercise"])
    r = reaction_for(a, b, kind)
    pairs.append({"before": a, "after": b, "kind": kind, "pv": progress_value(b), "direction": r["direction"], "message": r["message"], "change": r["change"]})
out["reactions"] = pairs

ids = [c["id"] for c in COSMETICS]
users = []
for _ in range(80):
    u = {"plan": R.choice(["free", "premium"]), "unlocked_cosmetics": R.sample(["hat_gold_crown", "acc_headband", "acc_sweatband"], R.randint(0, 2)),
         "buddy": {"equipped": {cat: R.choice(ids + ["missing"]) for cat in R.sample(["hat", "skin", "glasses", "accessory", "outfit", "background", "shape", "shoes"], R.randint(0, 5))}},
         "targets": R.choice([{}, {"calories": 1850.7, "protein_g": "120"}, {"water_ml": 0}]), "daily_calorie_goal": R.choice([None, 2100]), "daily_water_goal_ml": R.choice([None, 3000])}
    users.append({"in": u, "equipped": equipped_for(u), "targets": user_targets(u)})
out["users"] = users

path = os.path.join(os.path.dirname(__file__), "parity.json")
with open(path, "w") as f:
    json.dump(out, f, ensure_ascii=False)
print("wrote", path, {k: len(v) for k, v in out.items()})
