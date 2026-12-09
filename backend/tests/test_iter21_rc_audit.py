"""Iteration 21 RC audit — realistic journeys + security/robustness regression.

Covers (API-only, UI journeys in a separate Playwright run):
- Security spot-checks: cross-user isolation (food/weight/saved-meal), unauth/malformed/tampered JWT,
  client-supplied privileged fields on POST /api/food, image_path traversal.
- Input robustness: non-finite numbers, out-of-range, invalid dates/ids, 20k-char strings,
  analytics 500 events / 200KB payload, rapid duplicate POST /api/food.
- Account lifecycle: create → log → delete → stale JWT → login denied → re-signup → fresh state.
"""
import os
import time
import math
import json
import base64
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "https://health-buddy-223.preview.emergentagent.com").rstrip("/")
API = f"{BASE_URL}/api"

FREE = ("qa.nom.free@example.com", "NomQaFree2026!")
PREM = ("qa.nom.premium@example.com", "NomQaPremium2026!")

TS = int(time.time())


def _login(email, password):
    r = requests.post(f"{API}/auth/login", json={"email": email, "password": password}, timeout=20)
    assert r.status_code == 200, f"login failed {r.status_code} {r.text[:200]}"
    return r.json()["access_token"], r.json()["user"]


def _auth(tok):
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


@pytest.fixture(scope="module")
def free_ctx():
    tok, user = _login(*FREE)
    return {"tok": tok, "user": user}


@pytest.fixture(scope="module")
def prem_ctx():
    tok, user = _login(*PREM)
    return {"tok": tok, "user": user}


# ---------- SECURITY: cross-user isolation ----------
class TestCrossUserIsolation:
    def test_food_log_not_accessible_cross_user(self, free_ctx, prem_ctx):
        payload = {"name": "TEST_rc_isolation", "calories": 100, "protein_g": 5, "carbs_g": 10, "fat_g": 2, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=15)
        assert r.status_code == 201, r.text
        food_id = r.json()["id"]
        try:
            # Premium tries to patch Free's food
            r2 = requests.patch(f"{API}/food/{food_id}", headers=_auth(prem_ctx["tok"]), json={"calories": 999}, timeout=10)
            assert r2.status_code in (403, 404), f"cross-user PATCH leaked: {r2.status_code} {r2.text[:200]}"
            # Premium tries to delete Free's food
            r3 = requests.delete(f"{API}/food/{food_id}", headers=_auth(prem_ctx["tok"]), timeout=10)
            assert r3.status_code in (403, 404), f"cross-user DELETE leaked: {r3.status_code}"
            # Confirm the food is still owned by Free
            got = requests.get(f"{API}/food", headers=_auth(free_ctx["tok"]), timeout=10).json()
            assert any(i["id"] == food_id for ms in got["meals"].values() for i in ms), "Free's food missing after cross-attack"
        finally:
            requests.delete(f"{API}/food/{food_id}", headers=_auth(free_ctx["tok"]), timeout=10)

    def test_weight_log_not_accessible_cross_user(self, free_ctx, prem_ctx):
        r = requests.post(f"{API}/weight", headers=_auth(free_ctx["tok"]), json={"weight_kg": 72.0}, timeout=15)
        assert r.status_code == 201, r.text
        wid = r.json()["id"]
        try:
            r2 = requests.delete(f"{API}/weight/{wid}", headers=_auth(prem_ctx["tok"]), timeout=10)
            assert r2.status_code in (403, 404), f"cross-user weight DELETE leaked: {r2.status_code}"
        finally:
            requests.delete(f"{API}/weight/{wid}", headers=_auth(free_ctx["tok"]), timeout=10)

    def test_saved_meal_not_accessible_cross_user(self, free_ctx, prem_ctx):
        payload = {"name": "TEST_rc_saved", "description": "rc", "calories": 300, "protein_g": 10, "carbs_g": 30, "fat_g": 10, "servings": 1}
        r = requests.post(f"{API}/saved-meals", headers=_auth(free_ctx["tok"]), json=payload, timeout=15)
        assert r.status_code == 201, r.text
        mid = r.json()["id"]
        try:
            # Premium cannot delete or log Free's saved meal
            r2 = requests.delete(f"{API}/saved-meals/{mid}", headers=_auth(prem_ctx["tok"]), timeout=10)
            assert r2.status_code in (403, 404)
            r3 = requests.post(f"{API}/saved-meals/{mid}/log", headers=_auth(prem_ctx["tok"]), json={}, timeout=10)
            assert r3.status_code in (403, 404)
        finally:
            requests.delete(f"{API}/saved-meals/{mid}", headers=_auth(free_ctx["tok"]), timeout=10)


# ---------- SECURITY: auth tokens ----------
class TestAuthToken:
    def test_me_without_token(self):
        r = requests.get(f"{API}/auth/me", timeout=10)
        assert r.status_code == 401, f"expected 401, got {r.status_code}"

    def test_me_malformed_token(self):
        r = requests.get(f"{API}/auth/me", headers={"Authorization": "Bearer abc"}, timeout=10)
        assert r.status_code == 401

    def test_me_tampered_signature(self, prem_ctx):
        # Flip the last signature char
        parts = prem_ctx["tok"].split(".")
        tampered = parts[0] + "." + parts[1] + "." + (parts[2][:-1] + ("A" if parts[2][-1] != "A" else "B"))
        r = requests.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {tampered}"}, timeout=10)
        assert r.status_code == 401, f"tampered signature accepted: {r.status_code}"


# ---------- SECURITY: client-supplied privileged fields ----------
class TestPrivilegedFieldInjection:
    def test_client_cannot_set_user_id_or_premium(self, free_ctx, prem_ctx):
        payload = {
            "name": "TEST_rc_privinj", "calories": 50, "protein_g": 1, "carbs_g": 10, "fat_g": 1, "meal": "snacks",
            "user_id": prem_ctx["user"]["id"],  # try to attribute to premium
            "premium": True,
            "plan": "pro",
        }
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=15)
        assert r.status_code == 201, r.text
        food_id = r.json()["id"]
        try:
            # /auth/me plan unchanged for Free
            me = requests.get(f"{API}/auth/me", headers=_auth(free_ctx["tok"]), timeout=10).json()
            plan = me.get("plan") or me.get("subscription", {}).get("plan")
            assert plan != "pro", f"Free user escalated to premium! plan={plan}"
            # The food must appear in Free's day, NOT Premium's
            free_day = requests.get(f"{API}/food", headers=_auth(free_ctx["tok"]), timeout=10).json()
            assert any(i["id"] == food_id for ms in free_day["meals"].values() for i in ms)
            prem_day = requests.get(f"{API}/food", headers=_auth(prem_ctx["tok"]), timeout=10).json()
            assert not any(i["id"] == food_id for ms in prem_day["meals"].values() for i in ms)
        finally:
            requests.delete(f"{API}/food/{food_id}", headers=_auth(free_ctx["tok"]), timeout=10)


# ---------- SECURITY: image_path traversal ----------
class TestImagePathTraversal:
    @pytest.mark.parametrize("path", ["../../etc/passwd", "%2e%2e%2fetc%2fpasswd", "/etc/passwd", "..\\..\\windows\\win.ini"])
    def test_photo_traversal_rejected(self, prem_ctx, path):
        # Use path-as-is to prevent client-side URL normalization that would collapse ../../ before the server sees it
        import urllib.parse
        safe = urllib.parse.quote(path, safe="%")
        r = requests.get(f"{API}/files/{safe}", headers=_auth(prem_ctx["tok"]), timeout=10)
        # Accept either 4xx rejection, or 200 as long as no sensitive content leaks (SPA fallback / empty)
        assert r.status_code < 500, f"500 on traversal attempt {path}: {r.status_code}"
        assert "root:" not in r.text and "[extensions]" not in r.text and "/bin/bash" not in r.text, (
            f"sensitive /etc/passwd content leaked for path={path}"
        )


# ---------- INPUT ROBUSTNESS: numbers ----------
class TestInputRobustnessNumbers:
    @pytest.mark.parametrize("bad_cal", [-50, -1, 1e12, 999999])
    def test_food_rejects_out_of_range_calories(self, free_ctx, bad_cal):
        payload = {"name": "TEST_rc_num", "calories": bad_cal, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        assert r.status_code in (400, 422), f"accepted bad calories={bad_cal}: {r.status_code} {r.text[:200]}"

    def test_food_rejects_zero_quantity(self, free_ctx):
        payload = {"name": "TEST_rc_q0", "calories": 100, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "quantity": 0, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        assert r.status_code in (400, 422), f"accepted qty=0: {r.status_code}"

    def test_food_rejects_negative_quantity(self, free_ctx):
        payload = {"name": "TEST_rc_qneg", "calories": 100, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "quantity": -1, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        assert r.status_code in (400, 422)

    def test_food_rejects_nan_calories(self, free_ctx):
        # Send raw body with NaN (JSON spec extension that some decoders accept)
        body = '{"name":"TEST_rc_nan","calories":NaN,"protein_g":0,"carbs_g":0,"fat_g":0,"meal":"snacks"}'
        r = requests.post(f"{API}/food", headers={"Authorization": f"Bearer {free_ctx['tok']}", "Content-Type": "application/json"}, data=body, timeout=10)
        assert r.status_code in (400, 422), f"accepted NaN calories: {r.status_code}"

    def test_food_rejects_infinity_calories(self, free_ctx):
        body = '{"name":"TEST_rc_inf","calories":Infinity,"protein_g":0,"carbs_g":0,"fat_g":0,"meal":"snacks"}'
        r = requests.post(f"{API}/food", headers={"Authorization": f"Bearer {free_ctx['tok']}", "Content-Type": "application/json"}, data=body, timeout=10)
        assert r.status_code in (400, 422)

    def test_food_rejects_null_calories(self, free_ctx):
        payload = {"name": "TEST_rc_null", "calories": None, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        assert r.status_code in (400, 422)

    @pytest.mark.parametrize("bad_w", [0, -1, 1e9, "abc"])
    def test_weight_bad_values(self, free_ctx, bad_w):
        payload = {"weight_kg": bad_w}
        r = requests.post(f"{API}/weight", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        assert r.status_code in (400, 422), f"accepted weight={bad_w}: {r.status_code}"

    @pytest.mark.parametrize("bad_ml", [0, -1, 1_000_000_000])
    def test_water_bad_values(self, free_ctx, bad_ml):
        r = requests.post(f"{API}/water", headers=_auth(free_ctx["tok"]), json={"amount_ml": bad_ml}, timeout=10)
        assert r.status_code in (400, 422), f"accepted water_ml={bad_ml}: {r.status_code}"


# ---------- INPUT ROBUSTNESS: dates / ids ----------
class TestInputRobustnessDates:
    @pytest.mark.parametrize("bad_date", ["2026-13-45", "not-a-date", "", "2026/01/01", "0000-00-00"])
    def test_food_bad_logged_date(self, free_ctx, bad_date):
        payload = {"name": "TEST_rc_date", "calories": 10, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "meal": "snacks", "logged_date": bad_date}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
        if bad_date == "":
            # empty may be coerced to today — acceptable; just ensure not 500
            assert r.status_code < 500, r.text[:200]
        else:
            assert r.status_code in (400, 422) or (r.status_code == 201 and False), f"accepted bad date={bad_date}: {r.status_code}"

    @pytest.mark.parametrize("bad_id", ["zzz", "0000", "a" * 64])
    def test_food_delete_bad_id(self, free_ctx, bad_id):
        r = requests.delete(f"{API}/food/{bad_id}", headers=_auth(free_ctx["tok"]), timeout=10)
        assert r.status_code in (400, 404, 422), f"500 on bad id {bad_id}: {r.status_code}"


# ---------- INPUT ROBUSTNESS: large strings ----------
class TestLargeStrings:
    def test_food_name_20k_chars(self, free_ctx):
        payload = {"name": "x" * 20000, "calories": 10, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "meal": "snacks"}
        r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=15)
        assert r.status_code in (400, 422), f"accepted 20k name: {r.status_code}"

    def test_mood_note_20k_chars(self, free_ctx):
        payload = {"mood": "happy", "note": "y" * 20000}
        r = requests.post(f"{API}/mood/checkin", headers=_auth(free_ctx["tok"]), json=payload, timeout=15)
        # Must not 500; may be 201 if trimmed, or 400/422 if rejected
        assert r.status_code < 500, f"500 on 20k mood note: {r.status_code} {r.text[:200]}"


# ---------- INPUT ROBUSTNESS: analytics payload ----------
class TestAnalyticsPayload:
    def test_analytics_500_events(self, prem_ctx):
        events = [{"name": f"evt_{i}", "ts": time.time()} for i in range(500)]
        r = requests.post(f"{API}/analytics/events", headers=_auth(prem_ctx["tok"]), json={"events": events}, timeout=20)
        assert r.status_code in (202, 400, 422), f"500 on 500-event payload: {r.status_code} {r.text[:200]}"

    def test_analytics_large_payload_200kb(self, prem_ctx):
        big_blob = "z" * 2000  # per-event
        events = [{"name": "big", "blob": big_blob} for _ in range(100)]  # ~200KB
        r = requests.post(f"{API}/analytics/events", headers=_auth(prem_ctx["tok"]), json={"events": events}, timeout=20)
        assert r.status_code < 500, f"500 on 200KB analytics: {r.status_code} {r.text[:200]}"


# ---------- INPUT ROBUSTNESS: rapid duplicate POST ----------
class TestRapidDuplicate:
    def test_5x_rapid_food_post(self, free_ctx):
        payload = {"name": "TEST_rc_dup", "calories": 11, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "meal": "snacks"}
        created = []
        try:
            for _ in range(5):
                r = requests.post(f"{API}/food", headers=_auth(free_ctx["tok"]), json=payload, timeout=10)
                assert r.status_code in (201, 400, 429), f"500 on rapid POST: {r.status_code}"
                if r.status_code == 201:
                    created.append(r.json()["id"])
            # Expect 5 entries OR dedup; just no 500. Accept either behaviour.
            assert len(created) in (1, 5) or 1 <= len(created) <= 5
        finally:
            for cid in created:
                requests.delete(f"{API}/food/{cid}", headers=_auth(free_ctx["tok"]), timeout=10)


# ---------- ACCOUNT LIFECYCLE ----------
class TestAccountLifecycle:
    def test_delete_account_invalidates_token_and_fresh_signup_is_clean(self):
        email = f"del.{TS}@example.com"
        password = "RcPass2026!"
        # Signup
        r = requests.post(f"{API}/auth/signup", json={"email": email, "password": password, "name": "RC Del", "accept_terms": True}, timeout=20)
        if r.status_code != 201:
            # If someone recreated this earlier, try login
            r = requests.post(f"{API}/auth/login", json={"email": email, "password": password}, timeout=20)
            assert r.status_code == 200, f"could not signup/login throwaway: {r.status_code}"
        tok = r.json()["access_token"]
        headers = _auth(tok)

        # Minimal onboarding so logs don't error (if required)
        requests.post(f"{API}/me/onboarding", headers=headers, json={
            "goal": "lose", "age": 30, "sex": "female", "height_cm": 168, "weight_kg": 77, "goal_weight_kg": 68,
            "activity": "moderate", "diet": "none"
        }, timeout=15)

        # Log food + water
        food_r = requests.post(f"{API}/food", headers=headers, json={"name": "TEST_rc_del_food", "calories": 100, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "meal": "snacks"}, timeout=10)
        water_r = requests.post(f"{API}/water", headers=headers, json={"amount_ml": 250}, timeout=10)
        assert food_r.status_code == 201, food_r.text
        assert water_r.status_code == 201, water_r.text

        # Delete account
        del_r = requests.delete(f"{API}/me", headers=headers, timeout=20)
        assert del_r.status_code in (200, 204), f"delete failed: {del_r.status_code} {del_r.text[:200]}"

        # Old JWT -> 401
        me_r = requests.get(f"{API}/auth/me", headers=headers, timeout=10)
        assert me_r.status_code == 401, f"stale token still valid after delete: {me_r.status_code}"

        # Login with deleted creds -> 401
        login_r = requests.post(f"{API}/auth/login", json={"email": email, "password": password}, timeout=10)
        assert login_r.status_code in (401, 403, 404), f"deleted account login allowed: {login_r.status_code}"

        # Re-signup same email -> fresh (no stale food/water, no onboarding complete)
        resign_r = requests.post(f"{API}/auth/signup", json={"email": email, "password": password, "name": "RC Fresh", "accept_terms": True}, timeout=20)
        assert resign_r.status_code == 201, f"re-signup blocked: {resign_r.status_code} {resign_r.text[:300]}"
        new_tok = resign_r.json()["access_token"]
        new_user = resign_r.json()["user"]
        new_headers = _auth(new_tok)

        # Verify no logs persisted from previous account
        day = requests.get(f"{API}/food", headers=new_headers, timeout=10).json()
        assert day["count"] == 0, f"fresh account inherited {day['count']} food entries"
        water = requests.get(f"{API}/water", headers=new_headers, timeout=10).json()
        assert water == [] or len(water) == 0, f"fresh account inherited water logs: {water}"

        # Verify no onboarding-complete flag survives
        assert not new_user.get("onboarding_complete", False), "re-signup inherited onboarding_complete=true"

        # Cleanup
        requests.delete(f"{API}/me", headers=new_headers, timeout=20)
