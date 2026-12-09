"""Regression (iteration 16): an exercise logged without a calorie estimate (calories_burned=None) must not break
/progress or /reports/weekly (was TypeError → 500 in _daily_series)."""
import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx

import routes_auth
import routes_tracking


@pytest_asyncio.fixture
async def api(harness):
    app = FastAPI()
    for r in (routes_auth.router, routes_tracking.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "ex@example.com", "password": "pw-123456", "name": "E", "accept_terms": True})
        h = {"Authorization": "Bearer " + r.json()["access_token"], "X-TZ-Offset": "0"}
        await c.post("/api/me/onboarding", headers=h, json={"name": "E", "profile": {"goal": "maintain", "age": 30, "height_cm": 170, "weight_kg": 70, "sex": "male", "activity_level": "moderate", "units": "metric"}})
        yield c, h


@pytest.mark.asyncio
async def test_progress_and_weekly_report_survive_exercise_without_calories(api):
    c, h = api
    r = await c.post("/api/exercise", headers=h, json={"activity": "Stretching", "duration_min": 15})  # no calories_burned
    assert r.status_code == 201 and r.json()["calories_burned"] is None
    await c.post("/api/exercise", headers=h, json={"activity": "Run", "duration_min": 30, "calories_burned": 300})
    for rng in (7, 30, 90, 365):
        p = await c.get("/api/progress", headers=h, params={"range": rng})
        assert p.status_code == 200, (rng, p.text[:120])
    ex = await c.get("/api/exercise", headers=h)
    assert ex.status_code == 200 and ex.json()["total_burned"] == 300
