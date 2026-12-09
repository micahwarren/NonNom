"""Regression: "What should I eat?" ideas can be generated/refreshed without limit; the free meal-recommendation
allowance is consumed only when the user actually logs ("chooses") an idea, enforced server-side in POST /food/suggestion.
"""
import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx

import core
import routes_auth
import routes_food
import routes_tracking

FAKE = {"suggestions": [
    {"name": f"Meal {i}", "description": "d", "reason": "r", "calories": 400 + i, "protein_g": 30, "carbs_g": 40, "fat_g": 12, "servings": 1,
     "ingredients": [{"item": "chicken", "amount": "6 oz"}, {"item": "rice", "amount": "1 cup"}, {"item": "oil", "amount": "1 tbsp"}], "recipe": ["a", "b", "c"]}
    for i in range(3)]}
PICK = {"name": "Meal 0", "calories": 400, "protein_g": 30, "carbs_g": 40, "fat_g": 12, "serving_label": "1 serving", "meal": "lunch"}


@pytest_asyncio.fixture
async def api(harness, monkeypatch):
    _, database, _ = harness
    calls = {"llm": 0}

    async def fake_ai_json(system, text, image_b64=None, model=None):
        calls["llm"] += 1
        return FAKE
    monkeypatch.setattr(routes_tracking, "ai_json", fake_ai_json)
    app = FastAPI()
    for r in (routes_auth.router, routes_tracking.router, routes_food.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "feed@example.com", "password": "pw-123456", "name": "F", "accept_terms": True})
        h = {"Authorization": "Bearer " + r.json()["access_token"]}
        prof = {"goal": "maintain", "age": 30, "height_cm": 175, "weight_kg": 70, "sex": "male", "activity_level": "light", "units": "metric"}
        assert (await c.post("/api/me/onboarding", headers=h, json={"profile": prof})).status_code == 200
        yield c, h, database, calls


async def used(c, h):
    return (await c.get("/api/me/usage", headers=h)).json()["meal_recommendation"]


async def foods(c, h):
    return list(range((await c.get("/api/food", headers=h)).json()["count"]))


@pytest.mark.asyncio
async def test_refreshing_ideas_is_free_and_choosing_is_limited(api):
    c, h, _, calls = api
    limit = core.FREE_AI_LIMITS["meal_recommendation"]
    assert await used(c, h) == {"used": 0, "limit": limit}
    for i in range(1, 7):  # initial generation + 5 refreshes — every one is a real new generation, none consume a pick
        r = await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})
        assert r.status_code == 200 and len(r.json()["suggestions"]) == 3
        assert calls["llm"] == i
    assert await used(c, h) == {"used": 0, "limit": limit}

    for n in range(1, limit + 1):  # choosing an idea consumes exactly one pick each
        r = await c.post("/api/food/suggestion", headers=h, json=PICK)
        assert r.status_code == 201, r.text
        assert r.json()["source"] == "describe" and r.json()["data_source"] == "ai_estimate"
        assert await used(c, h) == {"used": n, "limit": limit}
    assert len(await foods(c, h)) == limit

    blocked = await c.post("/api/food/suggestion", headers=h, json=PICK)  # third pick → 402, no entry created
    assert blocked.status_code == 402 and "free meal recommendation" in blocked.json()["detail"]
    assert len(await foods(c, h)) == limit
    assert await used(c, h) == {"used": limit, "limit": limit}
    assert (await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})).status_code == 200  # ideas still refreshable


@pytest.mark.asyncio
async def test_choose_cannot_smuggle_photo_or_other_source(api):
    c, h, _, _ = api
    r = await c.post("/api/food/suggestion", headers=h, json={**PICK, "source": "photo", "data_source": "database", "image_path": "uploads/x/y.jpg"})
    assert r.status_code in (201, 403)
    if r.status_code == 201:
        assert r.json()["source"] == "describe" and r.json()["data_source"] == "ai_estimate" and not r.json().get("image_path")


@pytest.mark.asyncio
async def test_failed_generation_consumes_nothing(api, monkeypatch):
    c, h, _, _ = api
    async def boom(*a, **k):
        raise RuntimeError("model down")
    monkeypatch.setattr(routes_tracking, "ai_json", boom)
    assert (await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})).status_code == 503
    assert (await used(c, h))["used"] == 0


@pytest.mark.asyncio
async def test_premium_unlimited_picks_unchanged(api, monkeypatch):
    c, h, _, _ = api
    monkeypatch.setattr(core, "is_premium", lambda u: True)
    n = core.FREE_AI_LIMITS["meal_recommendation"] + 2
    for _ in range(n):
        assert (await c.post("/api/food/suggestion", headers=h, json=PICK)).status_code == 201
    u = await used(c, h)
    assert u["limit"] is None and u["used"] == n
    assert len(await foods(c, h)) == n


@pytest.mark.asyncio
async def test_free_idea_refresh_cap_is_quiet_and_premium_exempt(api, monkeypatch):
    c, h, database, calls = api
    monkeypatch.setattr(routes_tracking, "FREE_IDEA_REFRESH_CAP", 3)
    for _ in range(3):
        assert (await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})).status_code == 200
    capped = await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})
    assert capped.status_code == 429 and "plenty of ideas" in capped.json()["detail"]
    assert calls["llm"] == 3  # the capped request never reached the model
    assert await used(c, h) == {"used": 0, "limit": core.FREE_AI_LIMITS["meal_recommendation"]}  # picks untouched
    assert "meal_idea_refresh" not in (await c.get("/api/me/usage", headers=h)).json()  # quiet: not a user-facing counter
    assert (await c.post("/api/food/suggestion", headers=h, json=PICK)).status_code == 201  # can still log an idea
    monkeypatch.setattr(core, "is_premium", lambda u: True)
    monkeypatch.setattr(routes_tracking, "is_premium", lambda u: True)
    for _ in range(5):
        assert (await c.post("/api/ai/feed-me", headers=h, json={"exclude": []})).status_code == 200
    assert await database.ai_usage.count_documents({"type": "meal_idea_refresh"}) == 3  # premium generations are not tallied
