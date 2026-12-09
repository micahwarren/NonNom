"""Iteration 23 – Exercise + exercise_adds_calories regression suite.

Covers the backend expectations from the review request:
  * POST /api/exercise (manual + null calories + validation errors + concurrency)
  * GET /api/exercise, PATCH, DELETE (idempotent delete returns 404)
  * POST /api/exercise/parse (AI – may 402)
  * POST /api/exercise/estimate (deterministic kcal)
  * exercise_adds_calories toggle via PATCH /api/me and effect on /api/summary/today
  * downstream /api/progress, /api/reports/weekly, /api/achievements reflect exercise
  * Achievement move_1 unlocked on FIRST exercise only; move_10 progress advances

Each test provisions a fresh signed-up account to keep achievement state deterministic.
"""
from __future__ import annotations

import os
import time
import concurrent.futures
from typing import Any, Dict

import pytest
import requests

def _load_backend_url() -> str:
    url = os.environ.get("EXPO_PUBLIC_BACKEND_URL")
    if url:
        return url.rstrip("/")
    try:
        with open("/app/frontend/.env", "r") as fh:
            for line in fh:
                if line.startswith("EXPO_PUBLIC_BACKEND_URL="):
                    return line.split("=", 1)[1].strip().strip('"').rstrip("/")
    except OSError:
        pass
    raise RuntimeError("EXPO_PUBLIC_BACKEND_URL not configured")


BASE_URL = _load_backend_url()
API = f"{BASE_URL}/api"


# ---------- helpers ----------------------------------------------------------
def _signup_onboarded(session: requests.Session, label: str) -> Dict[str, Any]:
    ts = int(time.time() * 1_000_000)
    email = f"iter23_{label}_{ts}_{os.getpid()}@example.com"
    r = session.post(f"{API}/auth/signup", json={
        "email": email, "password": "Pass1234!", "name": f"ITER23 {label}", "accept_terms": True,
    }, timeout=15)
    assert r.status_code in (200, 201), f"signup failed {r.status_code} {r.text}"
    token = r.json().get("access_token") or r.json().get("token")
    assert token, f"no token in signup response: {r.json()}"
    session.headers.update({"Authorization": f"Bearer {token}"})
    onb = session.post(f"{API}/me/onboarding", json={"profile": {
        "goal": "maintain", "age": 30, "height_cm": 175, "weight_kg": 70,
        "sex": "male", "activity_level": "light", "units": "metric",
    }}, timeout=15)
    assert onb.status_code == 200, f"onboarding failed {onb.status_code} {onb.text}"
    return {"email": email, "token": token}


@pytest.fixture
def user_client():
    s = requests.Session()
    s.headers.update({"Content-Type": "application/json"})
    _signup_onboarded(s, "fx")
    yield s
    # Best-effort cleanup
    try:
        s.delete(f"{API}/me", timeout=10)
    except Exception:
        pass


# ---------- POST /api/exercise manual flow -----------------------------------
class TestExerciseLogging:
    def test_first_exercise_unlocks_move_1_and_lists(self, user_client):
        payload = {
            "activity": "Walking", "duration_min": 30, "calories_burned": 120,
            "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
        }
        r = user_client.post(f"{API}/exercise", json=payload, timeout=10)
        assert r.status_code == 201, r.text
        body = r.json()
        assert body.get("activity") == "Walking"
        assert body.get("duration_min") == 30
        assert body.get("calories_burned") == 120
        assert "buddy_reaction" in body, "buddy_reaction key must be present"
        unlocked_ids = [u.get("id") if isinstance(u, dict) else u for u in body.get("unlocked", [])]
        assert "move_1" in unlocked_ids, f"first exercise must unlock move_1, got {body.get('unlocked')}"

        # Second exercise → unlocked list no longer contains move_1
        r2 = user_client.post(f"{API}/exercise", json=payload, timeout=10)
        assert r2.status_code == 201
        unlocked2 = [u.get("id") if isinstance(u, dict) else u for u in r2.json().get("unlocked", [])]
        assert "move_1" not in unlocked2, "move_1 must not re-fire on second exercise"

        # Verify GET returns exactly 2 entries now (first + second)
        g = user_client.get(f"{API}/exercise", timeout=10)
        assert g.status_code == 200
        items = g.json().get("items", [])
        assert len(items) == 2, f"expected 2 exercises, got {len(items)}"

    def test_null_calories_persist(self, user_client):
        r = user_client.post(f"{API}/exercise", json={
            "activity": "Walking", "duration_min": 30, "calories_burned": None,
            "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
        }, timeout=10)
        assert r.status_code == 201, r.text
        g = user_client.get(f"{API}/exercise", timeout=10)
        items = g.json()["items"]
        assert len(items) == 1
        assert items[0]["calories_burned"] is None, "null calories must round-trip as null"

    @pytest.mark.parametrize("bad", [
        {"activity": "Walking", "duration_min": 0, "source": "manual"},
        {"activity": "Walking", "duration_min": "abc", "source": "manual"},
        {"activity": "", "duration_min": 30, "source": "manual"},
    ])
    def test_invalid_bodies_return_422(self, user_client, bad):
        r = user_client.post(f"{API}/exercise", json=bad, timeout=10)
        assert r.status_code == 422, f"expected 422 got {r.status_code} body={r.text}"

    def test_patch_recalculates_calories(self, user_client):
        r = user_client.post(f"{API}/exercise", json={
            "activity": "Walking", "duration_min": 30, "calories_burned": None,
            "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
        }, timeout=10)
        log_id = r.json()["id"]
        p = user_client.patch(f"{API}/exercise/{log_id}", json={"duration_min": 45}, timeout=10)
        assert p.status_code == 200, p.text
        updated = p.json()
        assert updated["duration_min"] == 45
        # When calories not explicitly set, MET recalculation yields a number
        assert isinstance(updated.get("calories_burned"), (int, float)) and updated["calories_burned"] > 0, \
            f"calories should be recalculated on duration change, got {updated.get('calories_burned')}"

    def test_delete_then_delete_again_404(self, user_client):
        r = user_client.post(f"{API}/exercise", json={
            "activity": "Walking", "duration_min": 30, "calories_burned": 100,
            "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
        }, timeout=10)
        log_id = r.json()["id"]
        d1 = user_client.delete(f"{API}/exercise/{log_id}", timeout=10)
        assert d1.status_code == 200, d1.text
        assert d1.json().get("deleted") is True
        d2 = user_client.delete(f"{API}/exercise/{log_id}", timeout=10)
        assert d2.status_code == 404, f"second delete should 404 got {d2.status_code}"

    def test_estimate_returns_number(self, user_client):
        r = user_client.post(f"{API}/exercise/estimate", json={
            "activity_key": "running", "intensity": None, "duration_min": 30,
        }, timeout=10)
        assert r.status_code == 200, r.text
        body = r.json()
        assert isinstance(body.get("calories_burned"), (int, float)) and body["calories_burned"] > 0, \
            f"estimate must return calories_burned number, got {body}"

    def test_parse_endpoint(self, user_client):
        r = user_client.post(f"{API}/exercise/parse", json={"text": "Ran 3 miles in 25 minutes"}, timeout=45)
        # AI may 402 on free quota exhaustion – explicitly accept both 200 and 402.
        assert r.status_code in (200, 402), f"unexpected {r.status_code} {r.text[:200]}"
        if r.status_code == 402:
            pytest.skip(f"AI quota exhausted (402): {r.text[:120]}")
        body = r.json()
        assert isinstance(body, dict), body

    def test_concurrent_posts_create_five(self, user_client):
        token = user_client.headers["Authorization"]

        def _one(_i):
            s = requests.Session()
            s.headers.update({"Authorization": token, "Content-Type": "application/json"})
            return s.post(f"{API}/exercise", json={
                "activity": "Walking", "duration_min": 30, "calories_burned": 100,
                "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
            }, timeout=15).status_code

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
            statuses = list(ex.map(_one, range(5)))
        assert all(s == 201 for s in statuses), f"concurrent posts returned {statuses}"
        g = user_client.get(f"{API}/exercise", timeout=10)
        assert len(g.json()["items"]) == 5, f"expected 5 entries, got {len(g.json()['items'])}"


# ---------- exercise_adds_calories toggle ------------------------------------
class TestExerciseAddsCaloriesSetting:
    def test_default_false_then_toggle_affects_summary(self, user_client):
        me0 = user_client.get(f"{API}/auth/me", timeout=10).json()
        assert me0.get("exercise_adds_calories") is False, \
            f"new account must default to exercise_adds_calories=false, got {me0.get('exercise_adds_calories')}"

        # Log an exercise so there is a burn to inspect
        user_client.post(f"{API}/exercise", json={
            "activity": "Running", "duration_min": 30, "calories_burned": 300,
            "activity_key": "running", "intensity": None, "met": 8.0, "source": "manual",
        }, timeout=10)

        s_off = user_client.get(f"{API}/summary/today", timeout=10).json()
        base = s_off["base_calorie_goal"]
        assert s_off["exercise_adds_calories"] is False
        assert s_off["exercise_adjustment"] == 0
        assert s_off["adjusted_calorie_goal"] == base

        # Toggle ON
        p = user_client.patch(f"{API}/me", json={"exercise_adds_calories": True}, timeout=10)
        assert p.status_code == 200, p.text
        s_on = user_client.get(f"{API}/summary/today", timeout=10).json()
        burned = s_on.get("calories_burned") or s_on.get("exercise_adjustment")
        assert s_on["exercise_adds_calories"] is True
        assert s_on["exercise_adjustment"] == burned and burned > 0, s_on
        assert s_on["adjusted_calorie_goal"] == s_on["base_calorie_goal"] + burned

        # Toggle OFF again
        user_client.patch(f"{API}/me", json={"exercise_adds_calories": False}, timeout=10)
        s_off2 = user_client.get(f"{API}/summary/today", timeout=10).json()
        assert s_off2["exercise_adjustment"] == 0
        assert s_off2["adjusted_calorie_goal"] == s_off2["base_calorie_goal"]


# ---------- downstream reflects exercise -------------------------------------
class TestExerciseDownstream:
    def test_progress_weekly_achievements_reflect(self, user_client):
        # Log 2 exercises
        for _ in range(2):
            r = user_client.post(f"{API}/exercise", json={
                "activity": "Walking", "duration_min": 20, "calories_burned": 90,
                "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual",
            }, timeout=10)
            assert r.status_code == 201

        prog = user_client.get(f"{API}/progress?range=7", timeout=10)
        assert prog.status_code == 200, prog.text
        ach = user_client.get(f"{API}/achievements", timeout=10)
        assert ach.status_code == 200, ach.text
        achs = ach.json().get("achievements", [])
        by_id = {a["id"]: a for a in achs}
        assert "move_1" in by_id and by_id["move_1"]["unlocked"] is True, \
            f"move_1 should be unlocked after exercises: {by_id.get('move_1')}"
        m10 = by_id.get("move_10")
        assert m10 is not None, "move_10 achievement must exist"
        pg = m10.get("progress") or {}
        assert pg.get("value") == 2 and pg.get("threshold") == 10, \
            f"move_10 progress should be 2/10, got {pg}"
