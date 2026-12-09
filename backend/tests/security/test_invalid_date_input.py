"""Regression: malformed client date input to food/exercise/weight endpoints is a 400 with a plain message, never a 500."""
import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx

import routes_auth
import routes_food
import routes_tracking


@pytest_asyncio.fixture
async def api(harness):
    app = FastAPI()
    for r in (routes_auth.router, routes_food.router, routes_tracking.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "d@example.com", "password": "pw-123456", "name": "D", "accept_terms": True})
        yield c, {"Authorization": "Bearer " + r.json()["access_token"]}


BAD_DATES = ["not-a-date", "2026-13-45", "2026/09/30", "2026-09-30T10:00:00Z", "'; drop", "９９９９-９９-９９"]


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/food", "/api/exercise"])
async def test_invalid_date_query_is_400(api, path):
    c, h = api
    for bad in BAD_DATES:
        r = await c.get(path, headers=h, params={"date": bad})
        assert r.status_code == 400, (path, bad, r.status_code)
        assert r.json() == {"detail": "Invalid date; use YYYY-MM-DD"}
    ok = await c.get(path, headers=h, params={"date": "2026-09-30"})
    assert ok.status_code == 200
    assert (await c.get(path, headers=h)).status_code == 200


@pytest.mark.asyncio
async def test_invalid_logged_date_in_bodies_is_400(api):
    c, h = api
    for bad in BAD_DATES:
        assert (await c.post("/api/food", headers=h, json={"name": "x", "calories": 1, "logged_date": bad})).status_code == 400
        assert (await c.post("/api/weight", headers=h, json={"weight_kg": 70, "logged_date": bad})).status_code == 400
    assert (await c.post("/api/food", headers=h, json={"name": "x", "calories": 1, "logged_date": "2026-09-29"})).status_code == 201
    assert (await c.post("/api/weight", headers=h, json={"weight_kg": 70, "logged_date": "2026-09-29"})).status_code == 201
