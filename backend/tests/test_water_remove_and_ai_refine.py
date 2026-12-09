"""Water removal (`POST /water/remove`) and AI correction (`POST /food/ai/refine`) contract tests.

Live-API tests against the running backend (same style as the iteration suites). The refine happy path calls the real
LLM once; validation/limit cases do not.
"""

import os
import time

import pytest
import requests
from dotenv import load_dotenv

load_dotenv("/app/frontend/.env")
API = f"{os.environ['EXPO_PUBLIC_BACKEND_URL'].rstrip('/')}/api"


@pytest.fixture(scope="module")
def auth():
    s = requests.Session()
    email, password = f"qa.water.{int(time.time() * 1000)}@example.com", "WaterQa2026!"
    r = s.post(f"{API}/auth/signup", json={"email": email, "password": password, "name": "Water QA", "accept_terms": True}, timeout=40)
    assert r.status_code in (200, 201), r.text
    token = r.json()["access_token"]
    return s, {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _water_total(s, h):
    return s.get(f"{API}/summary/today", headers=h, timeout=40).json()["water_ml"]


def test_remove_shrinks_newest_entry_then_deletes_in_order(auth):
    s, h = auth
    for ml in (250, 500):
        assert s.post(f"{API}/water", json={"amount_ml": ml}, headers=h, timeout=40).status_code == 201
    assert _water_total(s, h) == 750
    r = s.post(f"{API}/water/remove", json={"amount_ml": 250}, headers=h, timeout=40)
    assert r.status_code == 200, r.text
    assert r.json()["removed_ml"] == 250 and r.json()["water_ml"] == 500
    assert "buddy_reaction" not in r.json()  # removing water is quiet: no Nom reaction
    logs = s.get(f"{API}/water", headers=h, timeout=40).json()
    assert sorted(l["amount_ml"] for l in logs) == [250, 250]  # the 500 entry was shrunk, not deleted
    r = s.post(f"{API}/water/remove", json={"amount_ml": 2000}, headers=h, timeout=40)
    assert r.json()["removed_ml"] == 500 and r.json()["water_ml"] == 0
    assert _water_total(s, h) == 0
    r = s.post(f"{API}/water/remove", json={"amount_ml": 250}, headers=h, timeout=40)
    assert r.status_code == 200 and r.json()["removed_ml"] == 0  # nothing left: no-op, never negative


def test_remove_validates_amount(auth):
    s, h = auth
    assert s.post(f"{API}/water/remove", json={"amount_ml": 0}, headers=h, timeout=40).status_code == 422
    assert s.post(f"{API}/water/remove", json={"amount_ml": 250}, timeout=40).status_code in (401, 403)


def test_refine_validation(auth):
    s, h = auth
    items = [{"name": "Eggs", "serving_label": "2 eggs", "calories": 180, "protein_g": 12, "carbs_g": 2, "fat_g": 14, "quantity": 1}]
    assert s.post(f"{API}/food/ai/refine", json={"text": "no", "items": items}, headers=h, timeout=40).status_code == 422
    assert s.post(f"{API}/food/ai/refine", json={"text": "it is mac and cheese", "items": items, "scan_id": "000000000000000000000000"}, headers=h, timeout=40).status_code == 404


def test_refine_text_only_applies_correction(auth):
    s, h = auth
    items = [
        {"name": "Scrambled eggs", "serving_label": "2 eggs", "calories": 180, "protein_g": 12, "carbs_g": 2, "fat_g": 14, "quantity": 1},
        {"name": "Toast", "serving_label": "1 slice", "calories": 80, "protein_g": 3, "carbs_g": 15, "fat_g": 1, "quantity": 2},
    ]
    r = s.post(f"{API}/food/ai/refine", json={"text": "no it is mac and cheese, not eggs thank you", "items": items}, headers=h, timeout=90)
    assert r.status_code == 200, r.text
    body = r.json()
    names = " ".join(i["name"].lower() for i in body["items"])
    assert "mac" in names and "egg" not in names
    assert any(i["name"].lower() == "toast" for i in body["items"])  # untouched item preserved
    assert body["note"] and len(body["note"]) <= 140
    # corrections never touch the free AI-log pool
    usage = s.get(f"{API}/me/usage", headers=h, timeout=40).json()
    assert usage["ai_log"]["used"] == 0
