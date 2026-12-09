"""Barcode naming: numeric/placeholder product names from Open Food Facts are never shown; USDA label data fills the gap."""
import routes_food as rf


class _Resp:
    def __init__(self, payload, status=200):
        self._p, self.status_code = payload, status

    def raise_for_status(self):
        pass

    def json(self):
        return self._p


def test_real_name_rejects_numbers_and_placeholders():
    assert rf._real_name("0028400064057", None, "Tortilla chips") == "Tortilla chips"
    assert rf._real_name("  ", "12-34", "#") is None
    assert rf._real_name("Nutella") == "Nutella"


def test_off_item_with_numeric_name_is_not_a_product():
    assert rf._off_product_to_item({"product_name": "0028400064057", "nutriments": {"energy-kcal_100g": 500}}) is None


def test_barcode_falls_back_to_usda_name_and_serving(monkeypatch):
    off = {"status": 1, "product": {"code": "0028400064057", "product_name": "0028400064057", "brands": None,
                                     "nutriments": {"energy-kcal_100g": 536, "proteins_100g": 7.1, "carbohydrates_100g": 64, "fat_100g": 25}}}
    usda = {"foods": [{"description": "TOSTITOS BITE SIZE TORTILLA CHIPS", "brandOwner": "Frito-Lay", "servingSize": 28, "servingSizeUnit": "g", "householdServingFullText": "about 24 chips"}]}

    def fake_get(url, params=None, headers=None, timeout=None):
        return _Resp(off) if "openfoodfacts" in url else _Resp(usda)

    monkeypatch.setattr(rf.requests, "get", fake_get)
    monkeypatch.setattr(rf, "USDA_API_KEY", "real-key")
    item = rf._off_barcode_sync("0028400064057")
    assert item["name"] == "Tostitos Bite Size Tortilla Chips"
    assert item["brand"] == "Frito-Lay"
    assert item["serving_g"] == 28 and item["serving_label"] == "about 24 chips (28 g)"
    assert item["per_serving"]["calories"] == 150


def test_barcode_variants_cover_upc_ean_gtin():
    assert rf._barcode_variants("0041570054161") == ["0041570054161", "041570054161"]
    assert rf._barcode_variants("041570054161") == ["041570054161", "0041570054161"]
    assert "12345678" in rf._barcode_variants("12345678")


def test_unknown_to_off_falls_back_to_full_usda_product(monkeypatch):
    usda = {"foods": [{"fdcId": 123, "description": "GREAT VALUE WHOLE MILK", "brandOwner": "Walmart", "servingSize": 240, "servingSizeUnit": "ml",
                       "householdServingFullText": "1 cup", "foodNutrients": [{"nutrientId": 1008, "value": 61}, {"nutrientId": 1003, "value": 3.2}, {"nutrientId": 1005, "value": 4.8}, {"nutrientId": 1004, "value": 3.3}]}]}

    def fake_get(url, params=None, headers=None, timeout=None):
        return _Resp({"status": 0}, 404) if "openfoodfacts" in url else _Resp(usda)

    monkeypatch.setattr(rf.requests, "get", fake_get)
    monkeypatch.setattr(rf, "USDA_API_KEY", "real-key")
    item = rf._off_barcode_sync("078742351001")
    assert item["provider"] == "usda" and item["name"] == "Great Value Whole Milk" and item["brand"] == "Walmart"
    assert item["serving_g"] == 240 and item["serving_label"] == "1 cup (240 g)" and item["per_serving"]["calories"] == 146
    assert item["barcode"] == "078742351001"


def test_all_zero_code_never_queries_usda_with_empty_filter(monkeypatch):
    calls = []

    def fake_get(url, params=None, headers=None, timeout=None):
        calls.append(params.get("query") if params else None)
        return _Resp({"status": 0}, 404) if "openfoodfacts" in url else _Resp({"foods": [{"description": "RANDOM", "fdcId": 1}]})

    monkeypatch.setattr(rf.requests, "get", fake_get)
    monkeypatch.setattr(rf, "USDA_API_KEY", "real-key")
    assert rf._usda_branded_for_upc("000000000000") is None
    assert "gtinUpc:" not in calls
    assert not rf._plausible_barcode("000000000000") and rf._plausible_barcode("041570054161")
