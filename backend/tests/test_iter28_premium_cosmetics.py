"""Iteration 28 — Premium wardrobe expansion (70 new PREMIUM cosmetics + new 'effect' category).

Covers:
  * GET /api/buddy/cosmetics as premium user → 109 items, 'effect' category present, every item has exactly one
    category, all new ids exist with unlock_type='premium' and available=true for premium.
  * POST /api/buddy/equip {category:'effect', cosmetic_id:'effect_fire'} as premium → 200 + equipped.effect==effect_fire,
    GET /api/me reflects the equipped effect, then revert to effect_none.
  * As FREE user: GET /api/buddy/cosmetics new premium items available=false; POST /api/buddy/equip 'effect_fire' → 402,
    outfit_knight → 402, effect_none → 200, mismatched category (category:'hat', cosmetic_id:'effect_fire') → 404.
"""
import os
import pytest
import requests

def _load_base_url() -> str:
    url = os.environ.get("EXPO_PUBLIC_BACKEND_URL") or os.environ.get("EXPO_BACKEND_URL") or ""
    if not url:
        try:
            with open("/app/frontend/.env", "r") as fh:
                for ln in fh:
                    if ln.startswith("EXPO_PUBLIC_BACKEND_URL="):
                        url = ln.split("=", 1)[1].strip().strip('"')
                        break
        except OSError:
            pass
    assert url, "EXPO_PUBLIC_BACKEND_URL not configured"
    return url.rstrip("/")


BASE_URL = _load_base_url()

PREMIUM_EMAIL = "qa.nom.premium@example.com"
PREMIUM_PASSWORD = "NomQaPremium2026!"
FREE_EMAIL = "qa.nom.free@example.com"
FREE_PASSWORD = "NomQaFree2026!"

NEW_HATS = ["hat_wizard", "hat_grad", "hat_viking", "hat_propeller", "hat_halo", "hat_cat", "hat_bucket"]
NEW_GLASSES = ["glasses_heart", "glasses_aviator", "glasses_monocle"]
NEW_ACCESSORIES = ["acc_chain", "acc_cape", "acc_fanny", "acc_clown", "acc_shaker", "acc_devil_wings"]
NEW_SHOES = ["shoes_hightops", "shoes_slides", "shoes_cowboy", "shoes_gold", "shoes_flame"]
NEW_OUTFITS = ["outfit_varsity", "outfit_tuxedo", "outfit_basketball", "outfit_tracksuit", "outfit_ninja",
               "outfit_knight", "outfit_wizard", "outfit_dino", "outfit_broccoli", "outfit_carbs", "outfit_cheatday"]
NEW_SKINS = ["skin_lavender", "skin_lemon", "skin_galaxy"]
NEW_BGS = ["bg_neon", "bg_meadow", "bg_candy"]
NEW_EFFECTS = ["effect_fire", "effect_electric", "effect_rainbow", "effect_frost", "effect_hearts",
               "effect_stars", "effect_bubbles", "effect_gold"]
ALL_NEW_IDS = NEW_HATS + NEW_GLASSES + NEW_ACCESSORIES + NEW_SHOES + NEW_OUTFITS + NEW_SKINS + NEW_BGS + NEW_EFFECTS


def _login(email: str, password: str) -> str:
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": password}, timeout=20)
    assert r.status_code == 200, f"login failed for {email}: {r.status_code} {r.text}"
    body = r.json()
    token = body.get("access_token") or body.get("token")
    assert token, f"no token in login response: {body}"
    return token


@pytest.fixture(scope="module")
def premium_headers():
    tok = _login(PREMIUM_EMAIL, PREMIUM_PASSWORD)
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


@pytest.fixture(scope="module")
def free_headers():
    tok = _login(FREE_EMAIL, FREE_PASSWORD)
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


# ---------- backend: catalog as premium ----------
class TestCosmeticsCatalogPremium:
    def test_catalog_shape_and_counts(self, premium_headers):
        r = requests.get(f"{BASE_URL}/api/buddy/cosmetics", headers=premium_headers, timeout=20)
        assert r.status_code == 200, r.text
        data = r.json()
        items = data.get("items") or data.get("cosmetics") or []
        assert len(items) == 109, f"expected 109 items, got {len(items)}"
        cats = data.get("categories") or sorted({c["category"] for c in items})
        assert "effect" in cats, f"'effect' missing from categories: {cats}"
        # exactly one category per item
        for c in items:
            assert isinstance(c.get("category"), str) and c["category"], f"missing category on {c.get('id')}"

    def test_all_new_ids_present_premium_available(self, premium_headers):
        r = requests.get(f"{BASE_URL}/api/buddy/cosmetics", headers=premium_headers, timeout=20)
        assert r.status_code == 200
        data = r.json()
        items = data.get("items") or data.get("cosmetics") or []
        by_id = {c["id"]: c for c in items}
        for cid in ALL_NEW_IDS:
            assert cid in by_id, f"new cosmetic id missing: {cid}"
            c = by_id[cid]
            assert c.get("unlock_type") == "premium", f"{cid} unlock_type={c.get('unlock_type')}"
            assert c.get("available") is True, f"{cid} not available for premium"
        # effect_none is free and available for all
        assert by_id["effect_none"]["unlock_type"] == "free"
        assert by_id["effect_none"]["available"] is True


# ---------- backend: equip effect as premium ----------
class TestEquipEffectPremium:
    def test_equip_effect_fire_and_revert(self, premium_headers):
        r = requests.post(f"{BASE_URL}/api/buddy/equip",
                          headers=premium_headers,
                          json={"category": "effect", "cosmetic_id": "effect_fire"},
                          timeout=20)
        assert r.status_code == 200, f"equip effect_fire failed: {r.status_code} {r.text}"
        body = r.json()
        equipped = body.get("equipped") or body.get("buddy", {}).get("equipped") or {}
        assert equipped.get("effect") == "effect_fire", f"effect not equipped: {equipped}"
        # verify via /auth/me
        me = requests.get(f"{BASE_URL}/api/auth/me", headers=premium_headers, timeout=20)
        assert me.status_code == 200, me.text
        me_body = me.json()
        buddy = me_body.get("buddy") or {}
        me_eq = buddy.get("equipped") or {}
        assert me_eq.get("effect") == "effect_fire", f"/auth/me buddy.equipped missing effect: {me_eq}"
        # revert
        back = requests.post(f"{BASE_URL}/api/buddy/equip",
                             headers=premium_headers,
                             json={"category": "effect", "cosmetic_id": "effect_none"},
                             timeout=20)
        assert back.status_code == 200, back.text


# ---------- backend: free user ----------
class TestCosmeticsFreeUser:
    def test_free_sees_premium_items_unavailable(self, free_headers):
        r = requests.get(f"{BASE_URL}/api/buddy/cosmetics", headers=free_headers, timeout=20)
        assert r.status_code == 200
        data = r.json()
        items = data.get("items") or data.get("cosmetics") or []
        by_id = {c["id"]: c for c in items}
        # the new premium items should not be available
        for cid in ALL_NEW_IDS:
            assert cid in by_id, cid
            assert by_id[cid]["available"] is False, f"{cid} should be unavailable for free"
        # effect_none is available
        assert by_id["effect_none"]["available"] is True

    def test_free_equip_premium_effect_blocked(self, free_headers):
        r = requests.post(f"{BASE_URL}/api/buddy/equip", headers=free_headers,
                          json={"category": "effect", "cosmetic_id": "effect_fire"}, timeout=20)
        assert r.status_code == 402, f"expected 402 got {r.status_code}: {r.text}"

    def test_free_equip_premium_outfit_blocked(self, free_headers):
        r = requests.post(f"{BASE_URL}/api/buddy/equip", headers=free_headers,
                          json={"category": "outfit", "cosmetic_id": "outfit_knight"}, timeout=20)
        assert r.status_code == 402, f"expected 402 got {r.status_code}: {r.text}"

    def test_free_equip_free_effect_none_ok(self, free_headers):
        r = requests.post(f"{BASE_URL}/api/buddy/equip", headers=free_headers,
                          json={"category": "effect", "cosmetic_id": "effect_none"}, timeout=20)
        assert r.status_code == 200, r.text

    def test_free_mismatched_category_404(self, free_headers):
        r = requests.post(f"{BASE_URL}/api/buddy/equip", headers=free_headers,
                          json={"category": "hat", "cosmetic_id": "effect_fire"}, timeout=20)
        assert r.status_code == 404, f"expected 404 got {r.status_code}: {r.text}"
