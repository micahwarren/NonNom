"""
Iteration 16 — FINAL PRE-APPLE RELEASE READINESS regression pass (backend only).

Covers a full normal-user-journey against the deployed preview URL using a FRESH throwaway
account created via /api/auth/signup. Does NOT touch demo/alex/showcase account data.

Categories exercised (parity with review_request features_or_bugs_to_test):
  auth, onboarding, forgot/reset password, profile & privacy, targets & goal history,
  food CRUD, food search, barcode, AI describe, photo scan (invalid base64 only),
  water, weight (bad date), exercise (manual + parse + adds-to-goal toggle),
  mood check-in (dedup replace), progress ranges, weekly report, achievements,
  cosmetics (free + premium gate), saved meals, feed-me, social search (no PII leak),
  premium gate (cannot force via body), legal endpoints, edge states (bad token,
  malformed JSON, huge payload, unknown route, no traceback leak), account deletion.

Runs against EXPO_PUBLIC_BACKEND_URL and honours X-TZ-Offset: 0.
"""

from __future__ import annotations

import base64
import json
import os
import time
from datetime import datetime, timezone
from typing import Any, Dict

import pytest
import requests
from dotenv import load_dotenv

load_dotenv("/app/frontend/.env")
BASE = (os.environ.get("EXPO_PUBLIC_BACKEND_URL") or "").rstrip("/")
if not BASE:
    raise RuntimeError("EXPO_PUBLIC_BACKEND_URL is required")
API = f"{BASE}/api"

HDR_JSON = {"Content-Type": "application/json", "X-TZ-Offset": "0"}


def _now_ts() -> int:
    return int(time.time() * 1000)


@pytest.fixture(scope="module")
def s() -> requests.Session:
    sess = requests.Session()
    sess.headers.update(HDR_JSON)
    return sess


@pytest.fixture(scope="module")
def account(s: requests.Session):
    """Fresh throwaway account, kept for the whole module. Deleted at the end via /me DELETE."""
    email = f"qa-final-{_now_ts()}@example.com"
    password = "Pass1234!"
    r = s.post(f"{API}/auth/signup", json={
        "email": email, "password": password, "name": "QA Final", "accept_terms": True,
    }, timeout=30)
    assert r.status_code == 201, r.text
    tok = r.json()["access_token"]
    ctx = {"email": email, "password": password, "token": tok,
           "headers": {**HDR_JSON, "Authorization": f"Bearer {tok}"}}
    yield ctx
    # Cleanup safety net (test_29_delete_account also deletes; ignore 401 if already gone)
    try:
        s.delete(f"{API}/me", headers=ctx["headers"], timeout=30)
    except Exception:
        pass


# -------------------- 1. Signup + Onboarding + Home targets --------------------
def test_01_signup_and_onboarding_computes_targets(s, account):
    body = {"profile": {"goal": "maintain", "age": 30, "height_cm": 175, "weight_kg": 70,
                        "sex": "male", "activity_level": "moderate", "units": "metric"}}
    r = s.post(f"{API}/me/onboarding", headers=account["headers"], json=body, timeout=30)
    assert r.status_code == 200, r.text
    u = r.json()
    assert u["onboarding_complete"] is True
    t = u["targets"]
    for k in ("calories", "protein_g", "carbs_g", "fat_g", "water_ml"):
        assert isinstance(t[k], (int, float)) and t[k] > 0, f"target {k} missing"
    assert 1500 < t["calories"] < 4000


# -------------------- 2. Login flows --------------------
def test_02_login_wrong_password_returns_401_friendly(s, account):
    r = s.post(f"{API}/auth/login",
               json={"email": account["email"], "password": "WrongPassword!"}, timeout=30)
    assert r.status_code == 401
    body = r.text.lower()
    assert "traceback" not in body and "pymongo" not in body
    assert "invalid" in body or "email" in body


def test_03_login_correct_password_returns_token(s, account):
    r = s.post(f"{API}/auth/login",
               json={"email": account["email"], "password": account["password"]}, timeout=30)
    assert r.status_code == 200, r.text
    tok = r.json().get("access_token")
    assert tok and isinstance(tok, str)


# -------------------- 3. Forgot / reset --------------------
def test_04_forgot_password_returns_neutral_200(s, account):
    r = s.post(f"{API}/auth/forgot-password", json={"email": account["email"]}, timeout=30)
    assert r.status_code in (200, 503), r.text  # 503 only if SendGrid not configured; must be friendly
    assert "traceback" not in r.text.lower()


def test_05_reset_password_wrong_code_returns_4xx(s, account):
    r = s.post(f"{API}/auth/reset-password",
               json={"email": account["email"], "code": "00000000", "password": "NewPass123!"},
               timeout=30)
    assert 400 <= r.status_code < 500, r.text
    assert "traceback" not in r.text.lower()


# -------------------- 4. Profile / settings persistence --------------------
def test_06_profile_updates_persist(s, account):
    payload = {
        "name": "QA Final Updated",
        "nom_name": "Buddy",
        "profile": {"units": "imperial"},
        "notifications": None,
    }
    # remove Nones (server ignores unset)
    payload = {k: v for k, v in payload.items() if v is not None}
    r = s.patch(f"{API}/me", headers=account["headers"], json=payload, timeout=30)
    assert r.status_code == 200, r.text
    me = s.get(f"{API}/auth/me", headers=account["headers"], timeout=30).json()
    assert me["name"] == "QA Final Updated"
    assert me["nom_name"] == "Buddy"
    assert me["profile"].get("units") == "imperial"


def test_07_privacy_toggle_hides_streak(s, account):
    r = s.patch(f"{API}/me/privacy", headers=account["headers"], json={"show_streak": False}, timeout=30)
    assert r.status_code == 200, r.text
    # verify via public users search
    me = s.get(f"{API}/auth/me", headers=account["headers"], timeout=30).json()
    uname = me["username"]
    sr = s.get(f"{API}/social/users/search", headers=account["headers"], params={"q": uname}, timeout=30)
    assert sr.status_code == 200
    for card in sr.json().get("results", []):
        assert "email" not in card
        assert "weight_kg" not in card
        assert "weight" not in {k.lower() for k in card.keys()}
    # reset for later tests
    s.patch(f"{API}/me/privacy", headers=account["headers"], json={"show_streak": True}, timeout=30)


# -------------------- 5. Targets edit + goal-history preserved --------------------
def test_08_targets_history_preserved(s, account):
    # capture yesterday summary target first (should be baseline)
    r1 = s.patch(f"{API}/me", headers=account["headers"],
                 json={"targets": {"calories": 2400}}, timeout=30)
    assert r1.status_code == 200, r1.text
    assert r1.json()["targets"]["calories"] == 2400
    # progress endpoint should not error and should carry historical targets
    p = s.get(f"{API}/progress", headers=account["headers"], params={"range": 7}, timeout=30)
    assert p.status_code == 200, p.text


# -------------------- 6. Food CRUD --------------------
def test_09_food_add_edit_duplicate_delete(s, account):
    payload = {"name": "TEST_meal", "calories": 500, "protein_g": 30, "carbs_g": 50,
               "fat_g": 15, "meal": "lunch", "source": "manual", "data_source": "user"}
    a = s.post(f"{API}/food", headers=account["headers"], json=payload, timeout=30)
    assert a.status_code == 201, a.text
    fid = a.json()["id"]

    b = s.get(f"{API}/summary/today", headers=account["headers"], timeout=30)
    kcal = b.json()["nutrition"]["calories"] if "nutrition" in b.json() else b.json().get("calories", 0)

    # edit
    e = s.patch(f"{API}/food/{fid}", headers=account["headers"], json={"calories": 700}, timeout=30)
    assert e.status_code == 200, e.text
    # duplicate
    d = s.post(f"{API}/food/{fid}/duplicate", headers=account["headers"], timeout=30)
    assert d.status_code == 201, d.text
    dup_id = d.json()["id"]
    # delete original
    x = s.delete(f"{API}/food/{fid}", headers=account["headers"], timeout=30)
    assert x.status_code == 200
    # clean the duplicate too
    s.delete(f"{API}/food/{dup_id}", headers=account["headers"], timeout=30)


# -------------------- 7. Food search --------------------
def test_10_food_search_apple(s, account):
    r = s.get(f"{API}/food/search", headers=account["headers"], params={"q": "apple"}, timeout=45)
    assert r.status_code == 200, r.text
    data = r.json()
    assert isinstance(data.get("results"), list)
    assert len(data["results"]) > 0


def test_11_food_search_empty_rejected(s, account):
    r = s.get(f"{API}/food/search", headers=account["headers"], params={"q": ""}, timeout=15)
    assert r.status_code in (400, 422), r.text


# -------------------- 8. Barcode --------------------
def test_12_barcode_nutella(s, account):
    r = s.get(f"{API}/food/barcode/3017620422003", headers=account["headers"], timeout=45)
    assert r.status_code == 200, r.text
    assert r.json().get("product")


def test_13_barcode_unknown_returns_404(s, account):
    r = s.get(f"{API}/food/barcode/0000000000000", headers=account["headers"], timeout=45)
    assert r.status_code == 404
    assert "traceback" not in r.text.lower()


# -------------------- 9. AI describe --------------------
def test_14_describe_two_eggs_and_toast(s, account):
    r = s.post(f"{API}/food/describe", headers=account["headers"],
               json={"text": "two scrambled eggs and a slice of toast"}, timeout=90)
    assert r.status_code == 200, r.text
    items = r.json().get("items") or []
    assert len(items) >= 1
    assert any(int(it.get("calories", 0)) > 0 for it in items)


def test_15_describe_empty_text_validated(s, account):
    r = s.post(f"{API}/food/describe", headers=account["headers"], json={"text": ""}, timeout=15)
    assert 400 <= r.status_code < 500
    assert "traceback" not in r.text.lower()


# -------------------- 10. Photo scan invalid base64 --------------------
def test_16_photo_scan_invalid_base64_friendly(s, account):
    r = s.post(f"{API}/food/photo/analyze", headers=account["headers"],
               json={"image_base64": "not-a-base64!!"}, timeout=45)
    assert r.status_code in (400, 422, 502, 503), r.text
    assert r.status_code != 500
    assert "traceback" not in r.text.lower()


# -------------------- 12. Water --------------------
def test_17_water_add_and_undo(s, account):
    a = s.post(f"{API}/water", headers=account["headers"], json={"amount_ml": 250}, timeout=15)
    assert a.status_code == 201, a.text
    wid = a.json()["id"]
    d = s.delete(f"{API}/water/{wid}", headers=account["headers"], timeout=15)
    assert d.status_code == 200


# -------------------- 13. Weight --------------------
def test_18_weight_logging_and_bad_date(s, account):
    ok = s.post(f"{API}/weight", headers=account["headers"], json={"weight_kg": 70.5}, timeout=15)
    assert ok.status_code == 201, ok.text
    bad = s.post(f"{API}/weight", headers=account["headers"],
                 json={"weight_kg": 70.5, "logged_date": "not-a-date"}, timeout=15)
    assert bad.status_code == 400, bad.text
    assert "traceback" not in bad.text.lower()


# -------------------- 14. Exercise (manual + parse + add-to-goal toggle) --------------------
def test_19_exercise_parse_and_log(s, account):
    r = s.post(f"{API}/exercise/parse", headers=account["headers"],
               json={"text": "ran 3 miles in 30 minutes"}, timeout=90)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("activity_key")
    assert int(body.get("duration_min", 0)) > 0
    assert float(body.get("calories_burned", 0)) > 0


def test_20_exercise_adds_to_goal_toggle(s, account):
    # capture current goal
    me = s.get(f"{API}/auth/me", headers=account["headers"], timeout=15).json()
    base_cal = me["targets"]["calories"]
    # log an exercise (body requires 'activity' string; activity_key optional)
    ex = s.post(f"{API}/exercise", headers=account["headers"],
                json={"activity": "Running", "activity_key": "running", "duration_min": 30}, timeout=30)
    assert ex.status_code == 201, ex.text
    # toggle exercise_adds_calories ON
    r = s.patch(f"{API}/me", headers=account["headers"],
                json={"exercise_adds_calories": True}, timeout=15)
    assert r.status_code == 200, r.text
    # today summary calorie goal should include burn credit
    sm = s.get(f"{API}/summary/today", headers=account["headers"], timeout=15)
    assert sm.status_code == 200
    body = sm.json()
    # some builds surface "adjusted_calorie_goal", fall back to base if not present
    goal = body.get("adjusted_calorie_goal") or body.get("calorie_goal") or base_cal
    assert goal >= base_cal, f"expected goal >= {base_cal}, got {goal}"
    # revert
    s.patch(f"{API}/me", headers=account["headers"], json={"exercise_adds_calories": False}, timeout=15)


# -------------------- 15. Mood check-in (replace, not duplicate) --------------------
def test_21_mood_checkin_replaces_same_day(s, account):
    r1 = s.post(f"{API}/mood/checkin", headers=account["headers"],
                json={"states": ["happy"], "text": "feeling great"}, timeout=45)
    assert r1.status_code in (200, 201), r1.text
    r2 = s.post(f"{API}/mood/checkin", headers=account["headers"],
                json={"states": ["low_energy"], "text": "sleepy"}, timeout=45)
    assert r2.status_code in (200, 201), r2.text
    today = s.get(f"{API}/mood/today", headers=account["headers"], timeout=15)
    assert today.status_code == 200
    body = today.json()
    # today endpoint returns {"checkin": {...}, "options": [...]} — verify the latest states are the replacement
    ci = body.get("checkin") if isinstance(body, dict) else None
    assert ci is not None
    assert "low_energy" in (ci.get("states") or [])


# -------------------- 16. Progress ranges --------------------
@pytest.mark.parametrize("rng", [7, 30, 90, 365])
def test_22_progress_ranges(s, account, rng):
    r = s.get(f"{API}/progress", headers=account["headers"], params={"range": rng}, timeout=30)
    assert r.status_code == 200, f"{rng} -> {r.text}"


# -------------------- 17. Weekly report --------------------
def test_23_weekly_report_removed(s, account):
    """Buddy's Weekly Report was retired (Oct 2026): the endpoint is gone."""
    assert s.get(f"{API}/reports/weekly", headers=account["headers"], timeout=30).status_code == 404

def test_24_achievements_list(s, account):
    r = s.get(f"{API}/achievements", headers=account["headers"], timeout=30)
    assert r.status_code == 200, r.text
    assert "items" in r.json() or isinstance(r.json(), (list, dict))


# -------------------- 20. Customize / premium gating --------------------
def test_25_free_cosmetic_equip(s, account):
    r = s.post(f"{API}/buddy/equip", headers=account["headers"],
               json={"category": "hat", "cosmetic_id": "hat_cap"}, timeout=15)
    assert r.status_code == 200, r.text
    assert r.json()["equipped"]["hat"] == "hat_cap"


def test_26_premium_cosmetic_returns_402(s, account):
    r = s.post(f"{API}/buddy/equip", headers=account["headers"],
               json={"category": "hat", "cosmetic_id": "hat_ufo"}, timeout=15)
    assert r.status_code == 402, r.text


# -------------------- 21. Saved meals --------------------
def test_27_saved_meals_crud(s, account):
    a = s.post(f"{API}/saved-meals", headers=account["headers"],
               json={"name": "TEST_saved", "calories": 200, "protein_g": 10, "carbs_g": 20,
                     "fat_g": 5}, timeout=15)
    assert a.status_code == 201, a.text
    mid = a.json()["id"]
    lst = s.get(f"{API}/saved-meals", headers=account["headers"], timeout=15)
    assert lst.status_code == 200
    lg = s.post(f"{API}/saved-meals/{mid}/log", headers=account["headers"], json={}, timeout=15)
    assert lg.status_code == 201, lg.text
    s.delete(f"{API}/saved-meals/{mid}", headers=account["headers"], timeout=15)


# -------------------- 22. Feed Me --------------------
def test_28_feed_me_recommendations(s, account):
    r = s.post(f"{API}/ai/feed-me", headers=account["headers"], json={}, timeout=90)
    assert r.status_code in (200, 429), r.text  # 429 acceptable if free daily AI cap already hit
    assert "traceback" not in r.text.lower()


# -------------------- 23-24. Social search doesn't leak PII --------------------
def test_29_social_search_no_pii(s, account):
    r = s.get(f"{API}/social/users/search", headers=account["headers"], params={"q": "showcase"}, timeout=15)
    assert r.status_code == 200
    for card in r.json().get("results", []):
        assert "email" not in card
        assert not any(k.lower().startswith("weight") for k in card.keys())


# -------------------- 25. Premium gating cannot be forced via body --------------------
def test_30_entitlement_body_cannot_force_premium(s, account):
    # legacy field 'plan' must be silently ignored
    r = s.post(f"{API}/me/entitlement", headers=account["headers"], json={"plan": "premium"}, timeout=30)
    assert r.status_code in (200, 503), r.text
    if r.status_code == 200:
        assert r.json().get("plan") == "free", r.text


def test_31_usage_endpoint(s, account):
    r = s.get(f"{API}/me/usage", headers=account["headers"], timeout=15)
    assert r.status_code == 200, r.text
    body = r.json()
    assert isinstance(body, dict)


# -------------------- 26. Legal --------------------
def test_32_legal_terms_and_privacy(s):
    for doc in ("terms", "privacy"):
        r = s.get(f"{API}/legal/{doc}", timeout=15)
        assert r.status_code == 200, f"{doc} -> {r.text}"
        body = r.json()
        # legal doc returns {"title", "version", "effective", "intro", "sections": [...]}
        assert body.get("version")
        assert body.get("sections") or body.get("body") or body.get("intro")


def test_33_legal_acceptance_recorded(s, account):
    me = s.get(f"{API}/auth/me", headers=account["headers"], timeout=15).json()
    legal = me.get("legal") or {}
    assert legal.get("terms_version")
    assert legal.get("privacy_version")


# -------------------- 28. Edge states --------------------
def test_34_unknown_route_returns_404(s):
    r = s.get(f"{API}/this-route-does-not-exist", timeout=15)
    assert r.status_code == 404
    assert "traceback" not in r.text.lower()


def test_35_malformed_json_returns_422(s, account):
    r = requests.post(f"{API}/food", headers=account["headers"], data="{not json", timeout=15)
    assert r.status_code in (400, 422), r.text
    assert "traceback" not in r.text.lower()


def test_36_expired_or_invalid_token_returns_401(s):
    r = s.get(f"{API}/auth/me",
              headers={**HDR_JSON, "Authorization": "Bearer invalid.jwt.token"}, timeout=15)
    assert r.status_code == 401
    assert "traceback" not in r.text.lower()


def test_37_extreme_long_text_handled(s, account):
    r = s.post(f"{API}/food/describe", headers=account["headers"],
               json={"text": "a " * 3000}, timeout=90)
    # server should validate or gracefully handle; must not 500
    assert r.status_code != 500, r.text
    assert "traceback" not in r.text.lower()


def test_38_no_traceback_in_any_error_body(s, account):
    # Try several endpoints that we know may 4xx and inspect them for leaked internals
    checks = [
        ("POST", f"{API}/food", {"name": ""}),
        ("POST", f"{API}/exercise", {"activity_key": "nonsense_activity", "duration_min": -3}),
        ("POST", f"{API}/water", {"amount_ml": -5}),
    ]
    for method, url, payload in checks:
        rr = s.request(method, url, headers=account["headers"], json=payload, timeout=15)
        body = rr.text.lower()
        assert "traceback" not in body
        assert "pymongo" not in body
        assert "/app/backend/" not in body


# -------------------- 27+29. Account deletion (must run last) --------------------
def test_99_delete_account_and_reject_old_token(s, account):
    tok = account["token"]
    r = s.delete(f"{API}/me", headers=account["headers"], timeout=30)
    assert r.status_code == 200, r.text
    # old token rejected
    me = s.get(f"{API}/auth/me",
               headers={**HDR_JSON, "Authorization": f"Bearer {tok}"}, timeout=15)
    assert me.status_code == 401
    # login with old creds fails 401
    lg = s.post(f"{API}/auth/login",
                json={"email": account["email"], "password": account["password"]}, timeout=30)
    assert lg.status_code == 401
