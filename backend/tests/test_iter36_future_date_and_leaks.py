"""Iteration 36 release-readiness: future-date logging + response leakage checks."""
import datetime as dt
import os
import re
import uuid

import pytest
import requests
from dotenv import dotenv_values

ENV = dotenv_values(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
BASE = os.environ.get("TEST_BASE_URL", "http://localhost:8001")

SENSITIVE = ("apple_refresh_token", "APPLE_PRIVATE_KEY", "BEGIN PRIVATE KEY", "BEGIN RSA PRIVATE KEY", "XFH6TU5W4D")


def _no_leak(body_text: str):
    for s in SENSITIVE:
        assert s not in body_text, f"Leaked {s!r} in response body"


@pytest.fixture(scope="module")
def nomvis_token():
    r = requests.post(f"{BASE}/api/auth/login", json={"email": "nomvis@nomnom.app", "password": "NomVis123!"}, timeout=15)
    assert r.status_code == 200, r.text
    _no_leak(r.text)
    return r.json().get("access_token") or r.json()["token"]


def _hdr(tok):
    return {"Authorization": f"Bearer {tok}"}


def test_me_endpoint_contains_no_secret_fields(nomvis_token):
    r = requests.get(f"{BASE}/api/auth/me", headers=_hdr(nomvis_token), timeout=10)
    assert r.status_code == 200
    _no_leak(r.text)
    body = r.json()
    assert "apple_refresh_token" not in body


def test_auth_apple_garbage_token_returns_401_and_no_leak():
    r = requests.post(f"{BASE}/api/auth/apple", json={"identity_token": "x" * 40, "accept_terms": True}, timeout=15)
    assert r.status_code == 401
    _no_leak(r.text)
    assert "Apple" in r.json()["detail"]


def test_future_food_rejected_today_ok(nomvis_token):
    today = dt.date.today()
    tomorrow = today + dt.timedelta(days=1)
    yesterday = today - dt.timedelta(days=1)
    base = {"name": f"TEST_future_{uuid.uuid4().hex[:6]}", "calories": 100, "protein": 1, "carbs": 1, "fat": 1, "amount": 1, "unit": "serving", "meal_type": "snacks"}
    # Future → 400
    r = requests.post(f"{BASE}/api/food", json={**base, "logged_date": tomorrow.isoformat()}, headers=_hdr(nomvis_token), timeout=15)
    assert r.status_code == 400, r.text
    assert "future" in r.json().get("detail", "").lower()
    # Today → 201
    r2 = requests.post(f"{BASE}/api/food", json={**base, "logged_date": today.isoformat()}, headers=_hdr(nomvis_token), timeout=15)
    assert r2.status_code == 201, r2.text
    fid1 = r2.json().get("id") or r2.json().get("_id")
    # Yesterday → 201
    r3 = requests.post(f"{BASE}/api/food", json={**base, "logged_date": yesterday.isoformat()}, headers=_hdr(nomvis_token), timeout=15)
    assert r3.status_code == 201, r3.text
    fid2 = r3.json().get("id") or r3.json().get("_id")
    # cleanup
    for fid in (fid1, fid2):
        if fid:
            requests.delete(f"{BASE}/api/food/{fid}", headers=_hdr(nomvis_token), timeout=10)


def test_future_food_batch_rejected(nomvis_token):
    tomorrow = (dt.date.today() + dt.timedelta(days=1)).isoformat()
    body = {"items": [{"name": "TEST_batchfut", "calories": 50, "protein": 1, "carbs": 1, "fat": 1, "amount": 1, "unit": "serving", "meal_type": "snacks", "logged_date": tomorrow}]}
    r = requests.post(f"{BASE}/api/food/batch", json=body, headers=_hdr(nomvis_token), timeout=15)
    assert r.status_code == 400, r.text


def test_water_weight_exercise_future_unaffected(nomvis_token):
    today = dt.date.today().isoformat()
    for endpoint, payload in [
        ("/api/water", {"amount_ml": 250, "logged_date": today}),
        ("/api/weight", {"weight_kg": 70.0, "logged_date": today}),
        ("/api/exercise", {"activity": "TEST_walk", "duration_min": 15, "calories_burned": 50, "logged_date": today}),
    ]:
        r = requests.post(f"{BASE}{endpoint}", json=payload, headers=_hdr(nomvis_token), timeout=15)
        assert r.status_code in (200, 201), f"{endpoint} → {r.status_code} {r.text}"
