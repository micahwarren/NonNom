"""Iteration 30: live barcode lookups.

Verifies barcode-variant handling and USDA fallback through the public API:
  - 041570054161 and 0041570054161 return the same product (Almond Breeze), same name/serving.
  - 078742351001 (Great Value milk) → reports what we get (OFF, USDA, or 404).
  - 000000000000 → 404 with correct message.
  - 12 → 400 (invalid barcode length).

Requires a valid auth token via the premium QA account.
"""
import os
import pytest
import requests

BASE_URL = os.environ.get("EXPO_BACKEND_URL") or os.environ.get("EXPO_PUBLIC_BACKEND_URL") or "https://health-buddy-223.preview.emergentagent.com"
BASE_URL = BASE_URL.rstrip("/")

PREMIUM_EMAIL = "qa.nom.premium@example.com"
PREMIUM_PASSWORD = "NomQaPremium2026!"


@pytest.fixture(scope="module")
def token():
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": PREMIUM_EMAIL, "password": PREMIUM_PASSWORD}, timeout=15)
    if r.status_code != 200:
        pytest.skip(f"login failed status={r.status_code} body={r.text[:200]}")
    body = r.json()
    return body.get("access_token") or body.get("token")


@pytest.fixture
def auth(token):
    s = requests.Session()
    s.headers.update({"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    return s


# --- Barcode variants (UPC-A vs EAN-13 leading zero) ------------------------------
def test_almond_breeze_upca_matches_ean13(auth):
    """041570054161 (UPC-A, 12) and 0041570054161 (EAN-13 w/ leading 0) → same product."""
    r1 = auth.get(f"{BASE_URL}/api/food/barcode/041570054161", timeout=20)
    r2 = auth.get(f"{BASE_URL}/api/food/barcode/0041570054161", timeout=20)
    assert r1.status_code == 200, r1.text
    assert r2.status_code == 200, r2.text
    p1 = r1.json()["product"]; p2 = r2.json()["product"]
    assert p1["name"] == p2["name"], f"variant lookups returned different names: {p1['name']!r} vs {p2['name']!r}"
    assert "almond breeze" in p1["name"].lower(), f"expected Almond Breeze, got {p1['name']!r}"
    # serving should be '1 serving (240 ml)' or equivalent
    assert p1["serving_label"] == p2["serving_label"], f"serving mismatch: {p1['serving_label']!r} vs {p2['serving_label']!r}"
    assert "240" in p1["serving_label"], f"expected 240 ml serving, got {p1['serving_label']!r}"
    assert p1["per_serving"]["calories"] >= 0


# --- USDA fallback (OFF unknown) --------------------------------------------------
def test_great_value_milk_resolves_or_404(auth):
    """078742351001 — Great Value milk. May be OFF, USDA, or legitimately 404; report provider."""
    r = auth.get(f"{BASE_URL}/api/food/barcode/078742351001", timeout=25)
    print(f"\n[078742351001] status={r.status_code} body={r.text[:400]}")
    if r.status_code == 404:
        # acceptable per request wording — just report
        return
    assert r.status_code == 200, r.text
    p = r.json()["product"]
    # Name must not be a bare numeric placeholder
    assert p["name"], "product has no name"
    assert not p["name"].strip().replace("-", "").replace(" ", "").isdigit(), f"name is numeric placeholder: {p['name']!r}"
    assert p["provider"] in ("openfoodfacts", "usda"), f"unexpected provider {p['provider']!r}"


# --- Not found ---------------------------------------------------------------------
def test_zeros_barcode_returns_404(auth):
    r = auth.get(f"{BASE_URL}/api/food/barcode/000000000000", timeout=15)
    assert r.status_code == 404, r.text
    body = r.json()
    # FastAPI serializes HTTPException as {"detail": "..."}
    msg = body.get("detail") or body.get("message") or ""
    assert "couldn't find" in msg.lower() or "could not find" in msg.lower(), f"unexpected 404 message: {body!r}"


# --- Invalid barcode (too short) ---------------------------------------------------
def test_short_barcode_returns_400(auth):
    r = auth.get(f"{BASE_URL}/api/food/barcode/12", timeout=15)
    assert r.status_code == 400, r.text
    body = r.json()
    msg = body.get("detail") or body.get("message") or ""
    assert "invalid" in msg.lower(), f"unexpected 400 message: {body!r}"
