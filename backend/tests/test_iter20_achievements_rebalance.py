"""Iteration 20 - Achievements/cosmetics rebalance regression.

Validates the user-approved June 2026 rebalance (IDs unchanged, 53 badges,
easier thresholds, reordered cosmetic progression, UFO moved from streak_365
to streak_60, outfit_superhero + outfit_pirate marked legendary).
"""
import os
import time

import pytest
import requests

BASE_URL = os.environ.get("EXPO_BACKEND_URL", "https://health-buddy-223.preview.emergentagent.com").rstrip("/")
PREMIUM = {"email": "qa.nom.premium@example.com", "password": "NomQaPremium2026!"}
FREE = {"email": "qa.nom.free@example.com", "password": "NomQaFree2026!"}

# Reward id -> cosmetic display name (/api/achievements only returns reward_name)
REWARD_NAME = {
    "acc_sweatband": "Sweatband", "acc_headband": "NomNom Headband", "acc_floatie": "Pool Party",
    "outfit_pajamas": "Sleepy Stripes", "outfit_gym": "Gym Outfit", "outfit_business": "Business",
    "bg_ocean": "Ocean", "hat_chef": "Chef Hat", "hat_gold_crown": "Gold Crown",
    "outfit_athlete": "Athlete", "bg_night": "Night Sky", "bg_confetti": "Confetti",
    "hat_ufo": "UFO Pilot", "outfit_astronaut": "Space Cadet", "shoes_rocket": "Rocket Boots",
    "outfit_superhero": "Super Nom", "outfit_pirate": "Captain Nom",
}


# --- Shared helpers ---------------------------------------------------------
def _login(creds):
    r = requests.post(f"{BASE_URL}/api/auth/login", json=creds, timeout=30)
    assert r.status_code == 200, f"login failed {creds['email']}: {r.status_code} {r.text}"
    tok = r.json().get("token") or r.json().get("access_token")
    assert tok, f"no token in login response: {r.json()}"
    return {"Authorization": f"Bearer {tok}"}


@pytest.fixture(scope="module")
def premium_headers():
    return _login(PREMIUM)


@pytest.fixture(scope="module")
def free_headers():
    return _login(FREE)


def _get_ach(headers):
    r = requests.get(f"{BASE_URL}/api/achievements", headers=headers, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()["achievements"]


def _get_cosmetics(headers):
    r = requests.get(f"{BASE_URL}/api/buddy/cosmetics", headers=headers, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()["items"]


# --- /api/achievements shape + rebalanced values ----------------------------
# id: (name, threshold, reward_id_or_None, description_substring_of_threshold)
EXPECTED_ACH = {
    "early_bird":     ("Early Bird",            3,   "acc_sweatband", "3"),
    "water_30":       ("Well Watered",          10,  "acc_floatie",   "10"),
    "mood_30":        ("In Tune",               10,  "outfit_pajamas", "10"),
    "protein_30":     ("Protein Fortnight",     14,  "outfit_gym",    "14"),
    "on_target_30":   ("Steady Three Weeks",    20,  "outfit_business", "20"),
    "water_100":      ("Ocean Nom",             25,  "bg_ocean",      "25"),
    "meals_500":      ("Meal Master",           150, "hat_chef",      "150"),
    "move_50":        ("Regular Mover",         20,  "outfit_athlete", "20"),
    "days_100":       ("Forty-Five Days",       45,  "bg_night",      "45"),
    "on_target_365":  ("Balanced Sixty",        60,  "bg_confetti",   "60"),
    "streak_60":      ("Sixty Day Streak",      60,  "hat_ufo",       "60"),
    "streak_365":     ("Full Year Streak",      365, None,            "365"),
    "meals_2500":     ("Mission Logger",        400, "outfit_astronaut", "400"),
    "move_200":       ("Athlete",               50,  "shoes_rocket",  "50"),
    "streak_100":     ("Century Streak",        100, "outfit_superhero", "100"),
    "days_365":       ("A Hundred Days With Nom", 100, "outfit_pirate", "100"),
}


def test_achievements_count_and_rebalanced_values(premium_headers):
    items = _get_ach(premium_headers)
    assert len(items) == 53, f"expected 53 achievements, got {len(items)}"

    by_id = {a["id"]: a for a in items}
    for aid, (name, threshold, reward_id, _desc_sub) in EXPECTED_ACH.items():
        a = by_id.get(aid)
        assert a is not None, f"missing {aid}"
        assert a["name"] == name, f"{aid} name expected {name!r}, got {a['name']!r}"
        prog = a.get("progress") or {}
        assert prog.get("threshold") == threshold, (
            f"{aid} progress.threshold expected {threshold}, got {prog.get('threshold')}"
        )
        expected_reward_name = REWARD_NAME.get(reward_id) if reward_id else None
        assert a.get("reward_name") == expected_reward_name, (
            f"{aid} reward_name expected {expected_reward_name!r}, got {a.get('reward_name')!r}"
        )


def test_achievements_description_reflects_new_thresholds(premium_headers):
    by_id = {a["id"]: a for a in _get_ach(premium_headers)}
    for aid, (_n, _t, _r, needle) in EXPECTED_ACH.items():
        desc = by_id[aid].get("description", "")
        assert needle in desc, f"{aid} description {desc!r} missing {needle!r}"


def test_achievements_progress_and_unlocked_consistent(premium_headers):
    by_id = {a["id"]: a for a in _get_ach(premium_headers)}
    # Premium QA has ~5 foods logged → first_meal unlocked, progress visible
    fm = by_id["first_meal"]
    assert fm["unlocked"] is True, f"first_meal should be unlocked for Premium QA; got {fm}"
    prog = fm["progress"]
    assert prog["value"] >= 1 and prog["threshold"] == 1 and prog["pct"] == 1.0

    eb = by_id["early_bird"]
    eb_prog = eb["progress"]
    assert isinstance(eb_prog["value"], int) and eb_prog["threshold"] == 3
    assert 0.0 <= eb_prog["pct"] <= 1.0


# --- /api/buddy/cosmetics legendary + ordering ------------------------------
EXPECTED_ORDER = [
    "acc_sweatband", "acc_headband", "acc_floatie", "outfit_pajamas", "outfit_gym",
    "outfit_business", "bg_ocean", "hat_chef", "hat_gold_crown", "outfit_athlete",
    "bg_night", "bg_confetti", "hat_ufo", "outfit_astronaut", "shoes_rocket",
    "outfit_superhero", "outfit_pirate",
]


def test_buddy_cosmetics_legendary_flag(premium_headers):
    ach_items = [c for c in _get_cosmetics(premium_headers) if c.get("unlock_type") == "achievement"]
    assert ach_items, "no achievement cosmetics returned"
    legendary_ids = set()
    for c in ach_items:
        assert "legendary" in c, f"missing legendary on {c['id']}"
        assert isinstance(c["legendary"], bool), f"legendary not bool on {c['id']}: {c['legendary']!r}"
        if c["legendary"]:
            legendary_ids.add(c["id"])
    assert legendary_ids == {"outfit_superhero", "outfit_pirate"}, f"legendary set wrong: {legendary_ids}"


def test_buddy_cosmetics_sort_order(premium_headers):
    ach_items = [c for c in _get_cosmetics(premium_headers) if c.get("unlock_type") == "achievement"]
    present = {c["id"]: c.get("sort_order") for c in ach_items}
    for cid in EXPECTED_ORDER:
        assert cid in present, f"{cid} missing from achievement cosmetics"
        assert isinstance(present[cid], int), f"{cid} sort_order not int: {present[cid]!r}"
    sorted_ids = sorted(EXPECTED_ORDER, key=lambda i: present[i])
    assert sorted_ids == EXPECTED_ORDER, f"sort order mismatch\n got: {sorted_ids}\n want: {EXPECTED_ORDER}"
    assert sorted_ids[0] == "acc_sweatband"
    assert sorted_ids[-1] == "outfit_pirate"


EXPECTED_REQ_SUBSTR = {
    "acc_sweatband":     "3",
    "acc_headband":      "7",
    "acc_floatie":       "10",
    "outfit_pajamas":    "10",
    "outfit_gym":        "14",
    "outfit_business":   "20",
    "bg_ocean":          "25",
    "hat_chef":          "150",
    "hat_gold_crown":    "30",
    "outfit_athlete":    "20",
    "bg_night":          "45",
    "bg_confetti":       "60",
    "hat_ufo":           "60",
    "outfit_astronaut":  "400",
    "shoes_rocket":      "50",
    "outfit_superhero":  "100",
    "outfit_pirate":     "100",
}


def test_buddy_cosmetics_achievement_payload(premium_headers):
    items = _get_cosmetics(premium_headers)
    by_id = {c["id"]: c for c in items}
    for c in [c for c in items if c.get("unlock_type") == "achievement"]:
        ach = c.get("achievement")
        assert isinstance(ach, dict), f"no achievement block on {c['id']}"
        for k in ("id", "name", "requirement"):
            assert ach.get(k), f"{c['id']} missing achievement.{k}"
        prog = ach.get("progress")
        assert isinstance(prog, dict), f"{c['id']} missing progress"
        for k in ("value", "threshold", "pct"):
            assert k in prog, f"{c['id']} progress.{k} missing"

    for cid, needle in EXPECTED_REQ_SUBSTR.items():
        req = by_id[cid]["achievement"]["requirement"]
        assert needle in req, f"{cid} requirement should contain {needle!r}, got {req!r}"
    # Explicit check per spec: acc_floatie → 'Hit your water goal on 10 days'
    assert by_id["acc_floatie"]["achievement"]["requirement"] == "Hit your water goal on 10 days"


# --- Retroactive credit for early_bird on FREE QA ---------------------------
def _get_breakfast(headers):
    by_id = {a["id"]: a for a in _get_ach(headers)}
    eb = by_id["early_bird"]
    return int(eb["progress"]["value"]), bool(eb["unlocked"])


def _cosmetic_available_or_owned(headers, cid):
    for c in _get_cosmetics(headers):
        if c["id"] == cid:
            return bool(c.get("available") or c.get("owned"))
    raise AssertionError(f"{cid} missing from catalog")


def test_retroactive_credit_free_early_bird(free_headers):
    count, unlocked = _get_breakfast(free_headers)
    if unlocked:
        pytest.skip(f"early_bird already unlocked for FREE QA (count={count}); skip per spec")

    created_ids = []
    unlocked_from_logs = set()
    needed = max(0, 3 - count)
    try:
        for _ in range(needed):
            payload = {
                "name": "TEST_breakfast_toast",
                "calories": 150, "protein_g": 5, "carbs_g": 25, "fat_g": 3,
                "quantity": 1, "serving_size": "1 piece",
                "meal": "breakfast",
            }
            r = requests.post(f"{BASE_URL}/api/food", headers=free_headers, json=payload, timeout=30)
            assert r.status_code in (200, 201), f"food log failed: {r.status_code} {r.text}"
            data = r.json()
            fid = data.get("id") or (data.get("entry") or {}).get("id")
            if fid:
                created_ids.append(fid)
            for u in (data.get("unlocked") or []):
                uid = u.get("id") if isinstance(u, dict) else u
                if uid:
                    unlocked_from_logs.add(uid)
            time.sleep(0.2)

        new_count, new_unlocked = _get_breakfast(free_headers)
        assert new_count >= 3, f"breakfast count still {new_count} after {needed} logs"
        assert new_unlocked or "early_bird" in unlocked_from_logs, (
            f"early_bird did not unlock. from_logs={unlocked_from_logs}, final_flag={new_unlocked}"
        )
        assert _cosmetic_available_or_owned(free_headers, "acc_sweatband"), (
            "acc_sweatband not available after early_bird unlock"
        )
    finally:
        for fid in created_ids:
            try:
                requests.delete(f"{BASE_URL}/api/food/{fid}", headers=free_headers, timeout=15)
            except Exception:
                pass
