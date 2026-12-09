"""Iteration 35 — Food search natural household servings & portions scaling (USDA)."""
import os
import pytest
import requests

BASE = os.environ.get("TEST_BASE_URL", "https://health-buddy-223.preview.emergentagent.com")


@pytest.fixture(scope="module")
def token():
    r = requests.post(f"{BASE}/api/auth/login", json={"email": "nomvis@nomnom.app", "password": "NomVis123!"}, timeout=15)
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _search(token, q):
    r = requests.get(f"{BASE}/api/food/search", params={"q": q}, headers={"Authorization": f"Bearer {token}"}, timeout=45)
    assert r.status_code == 200, r.text
    return r.json()["results"]


# natural household serving defaults
def test_egg_default_is_large_egg_whole(token):
    items = _search(token, "egg")
    whole = next((i for i in items if "Egg Whole" in i["name"] or "egg whole" in i["name"].lower()), None)
    assert whole is not None, [i["name"] for i in items[:5]]
    assert whole["brand"] is None
    assert whole["serving_label"] and "egg" in whole["serving_label"].lower()
    assert 40 <= whole["serving_g"] <= 60, whole["serving_g"]
    assert 60 <= whole["per_serving"]["calories"] <= 85
    assert whole["portions"] and whole["portions"][0]["label"] == whole["serving_label"]


def test_banana_1_medium_with_multiple_portions(token):
    items = _search(token, "banana")
    bananas = next((i for i in items if "Bananas, Raw" in i["name"]), items[0])
    assert bananas["brand"] is None
    assert "medium" in bananas["serving_label"].lower()
    assert 90 <= bananas["per_serving"]["calories"] <= 125
    assert len(bananas["portions"]) >= 3


def test_apple_1_medium(token):
    items = _search(token, "apple")
    apples = next((i for i in items if "Apples, Raw" in i["name"]), None)
    assert apples is not None, [i["name"] for i in items[:5]]
    assert "medium" in apples["serving_label"].lower()
    assert apples["portions"][0]["label"] == apples["serving_label"]


# per_serving == per_100g * serving_g/100 (±1)
def test_per_serving_scales_from_per_100g(token):
    items = _search(token, "egg")[:3]
    for it in items:
        g = it["serving_g"]
        for key in ("calories", "protein_g", "carbs_g", "fat_g"):
            expected = it["per_100g"][key] * g / 100.0
            actual = it["per_serving"][key]
            assert abs(actual - expected) <= 1.0, f"{it['name']} {key}: {actual} vs {expected}"


# brand != null sorts after generic ones
def test_generic_results_sort_before_branded(token):
    items = _search(token, "egg")
    first_brand = next((i for i, it in enumerate(items) if it.get("brand")), len(items))
    last_generic = max((i for i, it in enumerate(items) if not it.get("brand")), default=-1)
    assert last_generic < first_brand, f"generic foods must appear before branded: last_generic={last_generic} first_brand={first_brand}"


def test_apple_garbage_token_returns_401():
    r = requests.post(f"{BASE}/api/auth/apple", json={"identity_token": "x" * 40, "accept_terms": True}, timeout=20)
    assert r.status_code == 401
    assert "detail" in r.json()


def test_existing_password_login_and_me_has_providers(token):
    me = requests.get(f"{BASE}/api/auth/me", headers={"Authorization": f"Bearer {token}"}, timeout=10)
    assert me.status_code == 200
    body = me.json()
    assert body["has_password"] is True
    assert body["auth_providers"] == []
