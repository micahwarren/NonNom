"""Iteration 29: barcode serving-size inference regression.

Covers:
- Backend GET /api/food/barcode/{code} for Tostitos, Diet Coke, 038000138416 (Rice Krispies 28 g), and Nutella EU.
- Direct unit tests on routes_food._off_serving for free-text parse + per-serving kcal fallback.
"""
import os
import sys
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL") or os.environ["EXPO_BACKEND_URL"]
BASE_URL = BASE_URL.rstrip("/")

sys.path.insert(0, "/app/backend")
from routes_food import _off_serving  # noqa: E402


# --- unit helper tests -------------------------------------------------------
class TestOffServingHelper:
    def test_parse_grams_from_free_text(self):
        g, label = _off_serving({"serving_size": "2 cookies (28g)"}, {})
        assert g == 28.0, f"expected 28 got {g}"

    def test_parse_oz_as_grams(self):
        g, label = _off_serving({"serving_size": "1 oz"}, {})
        assert round(g, 1) == 28.4, f"expected ~28.4 g got {g}"

    def test_per_serving_kcal_ratio_fallback(self):
        g, label = _off_serving({}, {"energy-kcal_serving": 150, "energy-kcal_100g": 500})
        assert g == 30.0, f"expected 30 g derived got {g}"

    def test_fallback_100g_when_nothing(self):
        g, label = _off_serving({}, {})
        assert g == 100.0 and label == "100 g"


# --- live barcode tests ------------------------------------------------------
@pytest.fixture(scope="module")
def auth_headers():
    s = requests.Session()
    r = s.post(f"{BASE_URL}/api/auth/login", json={
        "email": "qa.nom.premium@example.com", "password": "NomQaPremium2026!",
    }, timeout=15)
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code}: {r.text[:200]}")
    j = r.json()
    tok = j.get("access_token") or j.get("token")
    return {"Authorization": f"Bearer {tok}"}


def _purge(code: str, headers):
    # Admin-less purge: use the API's own 30-day cache logic by hitting dev endpoint if present. Otherwise simply hit it
    # once (cache will be fresh and reflect new backend logic since the main agent purged '100 g' entries).
    return requests.get(f"{BASE_URL}/api/food/barcode/{code}", headers=headers, timeout=20)


class TestBarcodeServing:
    def test_tostitos_28g(self, auth_headers):
        r = _purge("028400064057", auth_headers)
        assert r.status_code == 200, r.text[:300]
        p = r.json()["product"]
        assert abs(p["serving_g"] - 28) < 1.5, f"Tostitos serving_g={p['serving_g']}"
        assert "28" in p["serving_label"] and "100 g" != p["serving_label"], p["serving_label"]
        assert 120 <= p["per_serving"]["calories"] <= 180, p["per_serving"]

    def test_diet_coke_can(self, auth_headers):
        r = _purge("049000028911", auth_headers)
        assert r.status_code == 200, r.text[:300]
        p = r.json()["product"]
        assert 340 <= p["serving_g"] <= 360, f"Diet Coke serving_g={p['serving_g']}"
        label = p["serving_label"].lower()
        assert "can" in label or "ml" in label or "354" in label, p["serving_label"]

    def test_rice_krispies_28g(self, auth_headers):
        r = _purge("038000138416", auth_headers)
        assert r.status_code == 200, r.text[:300]
        p = r.json()["product"]
        assert abs(p["serving_g"] - 28) < 2, f"serving_g={p['serving_g']}"
        assert p["serving_label"] != "100 g"

    def test_nutella_eu_tolerant(self, auth_headers):
        # Nutella EU (3017620422003) may legitimately return 100 g if OFF truly has no label; just report.
        r = _purge("3017620422003", auth_headers)
        if r.status_code == 404:
            pytest.skip("Nutella EU not in OFF for this environment")
        assert r.status_code == 200, r.text[:300]
        p = r.json()["product"]
        print(f"[Nutella EU] serving_g={p['serving_g']} label={p['serving_label']}")
        assert p["serving_g"] >= 1
