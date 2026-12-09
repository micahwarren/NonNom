"""Iteration 32 — Grouped AI meals: batch group=true, PATCH ingredients, GET /food/{id}, AI refine title.

Covers:
  POST /api/food/batch (group=true/false, title, join-name fallback)
  PATCH /api/food/{id} (ingredients, quantity scaling regression, empty ingredients list 422)
  GET /api/food/{id} (ingredients, scan_id, 404 cross-user)
  GET /api/food/search, /food/recent, /food/barcode/{code} still routable
  POST /api/food/ai/refine (title in response, 422 for short text)
"""
import os
import time
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "https://health-buddy-223.preview.emergentagent.com").rstrip("/")

USER1 = {"email": "nomvis@nomnom.app", "password": "NomVis123!"}
USER2 = {"email": "alex@nomnom.app", "password": "AlexPass123!"}


def _login(email: str, password: str) -> str:
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": password}, timeout=20)
    assert r.status_code == 200, f"login failed {r.status_code}: {r.text[:200]}"
    tok = r.json().get("access_token") or r.json().get("token")
    assert tok, f"no token in login response: {r.text[:200]}"
    return tok


@pytest.fixture(scope="module")
def tok1():
    return _login(**USER1)


@pytest.fixture(scope="module")
def tok2():
    return _login(**USER2)


def _h(t):
    return {"Authorization": f"Bearer {t}", "Content-Type": "application/json"}


def _items(n=2):
    base = [
        {"name": "Chicken breast", "serving_label": "4 oz", "calories": 180, "protein_g": 36, "carbs_g": 0, "fat_g": 4, "quantity": 1},
        {"name": "Brown rice", "serving_label": "1 cup", "calories": 220, "protein_g": 5, "carbs_g": 46, "fat_g": 2, "quantity": 1},
        {"name": "Broccoli", "serving_label": "1 cup", "calories": 55, "protein_g": 4, "carbs_g": 11, "fat_g": 0.5, "quantity": 1},
    ]
    return base[:n]


_created_ids = []


def _cleanup(tok, ids):
    for i in ids:
        try:
            requests.delete(f"{BASE_URL}/api/food/{i}", headers=_h(tok), timeout=10)
        except Exception:
            pass


# ---------- POST /api/food/batch (group=true) ----------
class TestBatchGrouped:
    def test_group_true_with_title_returns_one_entry(self, tok1):
        payload = {"items": _items(3), "meal": "lunch", "group": True, "title": "Chicken rice plate"}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201, r.text
        body = r.json()
        assert "items" in body and len(body["items"]) == 1
        it = body["items"][0]
        _created_ids.append(it["id"])
        assert it["name"] == "Chicken rice plate"
        assert it["serving_label"] == "3 ingredients"
        assert it["calories"] == 180 + 220 + 55  # sum of item calories
        assert it["protein_g"] == round(36 + 5 + 4, 1)
        assert isinstance(it.get("ingredients"), list) and len(it["ingredients"]) == 3
        # per-serving values with quantity preserved (quantity=1 so per-serving == input)
        ing = it["ingredients"][0]
        assert ing["name"] == "Chicken breast"
        assert ing["quantity"] == 1
        assert round(ing["calories"]) == 180
        assert ing["protein_g"] == 36.0

    def test_group_true_per_serving_math_with_quantity(self, tok1):
        """Batch items arrive with totals (calories include quantity). Ingredients must be stored per-serving."""
        items = [{"name": "Egg", "serving_label": "1 egg", "calories": 150, "protein_g": 12, "carbs_g": 1, "fat_g": 10, "quantity": 2}]
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json={"items": items, "group": True, "meal": "breakfast", "title": "Scrambled eggs"}, timeout=20)
        assert r.status_code == 201, r.text
        it = r.json()["items"][0]
        _created_ids.append(it["id"])
        # Totals use batch inputs as-is (sum of item calories), without re-multiplying
        assert it["calories"] == 150, f"Expected 150 total (item already includes qty), got {it['calories']}"
        ing = it["ingredients"][0]
        assert ing["quantity"] == 2
        # Per-serving = total / qty = 150 / 2 = 75
        assert round(ing["calories"]) == 75, f"Expected per-serving 75, got {ing['calories']}"

    def test_group_true_without_title_joins_names(self, tok1):
        items = [
            {"name": "Apple", "calories": 95, "protein_g": 0, "carbs_g": 25, "fat_g": 0, "quantity": 1},
            {"name": "Banana", "calories": 105, "protein_g": 1, "carbs_g": 27, "fat_g": 0, "quantity": 1},
            {"name": "Yogurt", "calories": 120, "protein_g": 10, "carbs_g": 15, "fat_g": 2, "quantity": 1},
        ]
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json={"items": items, "group": True, "meal": "snacks"}, timeout=20)
        assert r.status_code == 201, r.text
        it = r.json()["items"][0]
        _created_ids.append(it["id"])
        assert it["name"] == "Apple, Banana & Yogurt"

    def test_group_false_still_creates_n_entries_regression(self, tok1):
        items = _items(2)
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json={"items": items, "group": False, "meal": "dinner"}, timeout=20)
        assert r.status_code == 201, r.text
        body = r.json()
        assert len(body["items"]) == 2
        for i in body["items"]:
            _created_ids.append(i["id"])
            # Non-grouped entries should NOT have an ingredients list
            assert not i.get("ingredients"), f"non-grouped entry should have no ingredients, got {i.get('ingredients')}"


# ---------- PATCH /api/food/{id} ----------
class TestPatchGrouped:
    def test_patch_ingredients_recomputes_totals(self, tok1):
        # Seed grouped meal
        payload = {"items": _items(2), "meal": "lunch", "group": True, "title": "Original"}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201
        log_id = r.json()["items"][0]["id"]
        _created_ids.append(log_id)
        # Patch: replace ingredients, rename
        new_ings = [
            {"name": "Salmon", "serving_label": "6 oz", "calories": 300, "protein_g": 35, "carbs_g": 0, "fat_g": 15, "quantity": 1},
            {"name": "Rice", "serving_label": "1 cup", "calories": 200, "protein_g": 4, "carbs_g": 44, "fat_g": 1, "quantity": 2},
        ]
        pr = requests.patch(f"{BASE_URL}/api/food/{log_id}", headers=_h(tok1), json={"ingredients": new_ings, "name": "Salmon bowl", "meal": "dinner"}, timeout=20)
        assert pr.status_code == 200, pr.text
        body = pr.json()
        assert body["name"] == "Salmon bowl"
        assert body["meal"] == "dinner"
        assert body["user_corrected"] is True
        assert body["serving_label"] == "2 ingredients"
        # calories = 300*1 + 200*2 = 700
        assert body["calories"] == 700, f"Expected 700, got {body['calories']}"
        assert body["protein_g"] == round(35 + 4 * 2, 1)

    def test_patch_quantity_only_on_normal_entry_scales(self, tok1):
        # Regression: non-grouped entry; patching quantity should scale macros proportionally
        single = {"name": "Toast", "calories": 100, "protein_g": 4, "carbs_g": 20, "fat_g": 1, "quantity": 1, "meal": "breakfast"}
        r = requests.post(f"{BASE_URL}/api/food", headers=_h(tok1), json=single, timeout=20)
        assert r.status_code == 201, r.text
        log_id = r.json()["id"]
        _created_ids.append(log_id)
        pr = requests.patch(f"{BASE_URL}/api/food/{log_id}", headers=_h(tok1), json={"quantity": 2}, timeout=20)
        assert pr.status_code == 200, pr.text
        body = pr.json()
        assert body["calories"] == 200, f"quantity 2x should scale 100→200, got {body['calories']}"
        assert body["protein_g"] == 8.0
        assert body["carbs_g"] == 40.0

    def test_patch_empty_ingredients_returns_422(self, tok1):
        # Seed any grouped meal
        payload = {"items": _items(2), "meal": "lunch", "group": True, "title": "To fail"}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201
        log_id = r.json()["items"][0]["id"]
        _created_ids.append(log_id)
        pr = requests.patch(f"{BASE_URL}/api/food/{log_id}", headers=_h(tok1), json={"ingredients": []}, timeout=20)
        assert pr.status_code == 422, f"Expected 422 for empty list, got {pr.status_code}: {pr.text[:200]}"


# ---------- GET /api/food/{log_id} ----------
class TestGetById:
    def test_get_grouped_entry_returns_ingredients(self, tok1):
        payload = {"items": _items(2), "meal": "lunch", "group": True, "title": "FetchMe", "scan_id": None}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201
        log_id = r.json()["items"][0]["id"]
        _created_ids.append(log_id)
        gr = requests.get(f"{BASE_URL}/api/food/{log_id}", headers=_h(tok1), timeout=15)
        assert gr.status_code == 200, gr.text
        body = gr.json()
        assert body["id"] == log_id
        assert body["name"] == "FetchMe"
        assert isinstance(body["ingredients"], list) and len(body["ingredients"]) == 2
        assert "scan_id" in body

    def test_get_other_users_entry_returns_404(self, tok1, tok2):
        # user1 creates, user2 tries to GET
        payload = {"items": _items(1), "meal": "lunch", "group": True, "title": "Private"}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201
        log_id = r.json()["items"][0]["id"]
        _created_ids.append(log_id)
        gr = requests.get(f"{BASE_URL}/api/food/{log_id}", headers=_h(tok2), timeout=15)
        assert gr.status_code == 404, f"Expected 404 for cross-user, got {gr.status_code}"

    def test_get_unknown_id_returns_404(self, tok1):
        gr = requests.get(f"{BASE_URL}/api/food/6ac0000000000000000000ff", headers=_h(tok1), timeout=15)
        assert gr.status_code == 404

    def test_literal_routes_still_route_correctly(self, tok1):
        # /food/search
        r1 = requests.get(f"{BASE_URL}/api/food/search", headers=_h(tok1), params={"q": "apple"}, timeout=20)
        assert r1.status_code == 200, f"search should 200, got {r1.status_code}: {r1.text[:200]}"
        assert "results" in r1.json()
        # /food/recent
        r2 = requests.get(f"{BASE_URL}/api/food/recent", headers=_h(tok1), timeout=15)
        assert r2.status_code == 200, r2.text
        assert isinstance(r2.json(), list)
        # /food/barcode/<code> — valid-looking barcode; result may be 200 or 404 but must not be swallowed by /food/{id}
        r3 = requests.get(f"{BASE_URL}/api/food/barcode/737628064502", headers=_h(tok1), timeout=20)
        assert r3.status_code in (200, 404, 503), f"barcode route broken: {r3.status_code}: {r3.text[:200]}"
        # Critically: must NOT be 400 "Invalid log id" from the id route
        if r3.status_code == 400:
            assert "barcode" in r3.text.lower(), f"barcode route swallowed by id route: {r3.text[:200]}"


# ---------- GET /api/food (day totals include grouped as 1 item) ----------
class TestDayTotals:
    def test_day_count_treats_grouped_as_one(self, tok1):
        # Baseline day
        d0 = requests.get(f"{BASE_URL}/api/food", headers=_h(tok1), timeout=15).json()
        baseline_count = d0["count"]
        baseline_cal = d0["totals"]["calories"]
        payload = {"items": _items(3), "meal": "lunch", "group": True, "title": "DayCountCheck"}
        r = requests.post(f"{BASE_URL}/api/food/batch", headers=_h(tok1), json=payload, timeout=20)
        assert r.status_code == 201
        log_id = r.json()["items"][0]["id"]
        _created_ids.append(log_id)
        expected_cal = r.json()["items"][0]["calories"]
        d1 = requests.get(f"{BASE_URL}/api/food", headers=_h(tok1), timeout=15).json()
        assert d1["count"] == baseline_count + 1, f"grouped meal must count as 1 (was {baseline_count}, now {d1['count']})"
        assert d1["totals"]["calories"] == baseline_cal + expected_cal


# ---------- POST /api/food/ai/refine ----------
class TestAiRefine:
    def test_refine_validation_short_text_422(self, tok1):
        r = requests.post(f"{BASE_URL}/api/food/ai/refine", headers=_h(tok1),
                          json={"text": "no", "items": [{"name": "x", "serving_label": "1", "calories": 10, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "quantity": 1}]}, timeout=20)
        assert r.status_code == 422, f"Expected 422 for text<3, got {r.status_code}: {r.text[:200]}"

    def test_refine_live_returns_title(self, tok1):
        """Live LLM call; may be 402 if quota exhausted or 502 on provider blip — accept those but prefer 200."""
        payload = {
            "text": "the toast was actually a bagel",
            "scan_id": None,
            "items": [
                {"name": "Scrambled eggs", "serving_label": "2 eggs", "calories": 180, "protein_g": 12, "carbs_g": 1, "fat_g": 14, "quantity": 1},
                {"name": "Toast", "serving_label": "1 slice", "calories": 80, "protein_g": 3, "carbs_g": 15, "fat_g": 1, "quantity": 1},
            ],
        }
        r = requests.post(f"{BASE_URL}/api/food/ai/refine", headers=_h(tok1), json=payload, timeout=60)
        if r.status_code in (402, 429, 502, 503):
            pytest.skip(f"refine upstream non-200 {r.status_code}: {r.text[:160]}")
        assert r.status_code == 200, r.text
        body = r.json()
        assert "items" in body and isinstance(body["items"], list) and len(body["items"]) >= 1
        assert "note" in body and isinstance(body["note"], str)
        assert "title" in body, f"refine response missing title: keys={list(body.keys())}"


def teardown_module(module):
    """Best-effort cleanup of created entries."""
    try:
        tok = _login(**USER1)
        _cleanup(tok, _created_ids)
    except Exception:
        pass
