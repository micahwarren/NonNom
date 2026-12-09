"""Regression: a concurrent achievement/social-post race must never turn a successful exercise log into a 500.

Two writes landing at once both pass emit_post's find_one check and both insert the same dedupe_key; the unique index
rejects the second with DuplicateKeyError. Before the fix that bubbled up as a 500 *after* the exercise entry was saved,
so the client showed an error and a retry created a duplicate workout.
"""
import asyncio

import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx
from pymongo.errors import DuplicateKeyError

import nutrition
import routes_auth
import routes_tracking


@pytest_asyncio.fixture
async def api(harness):
    _, database, _ = harness
    app = FastAPI()
    for r in (routes_auth.router, routes_tracking.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "race@example.com", "password": "pw-123456", "name": "R", "accept_terms": True})
        h = {"Authorization": "Bearer " + r.json()["access_token"]}
        prof = {"goal": "maintain", "age": 30, "height_cm": 175, "weight_kg": 70, "sex": "male", "activity_level": "light", "units": "metric"}
        assert (await c.post("/api/me/onboarding", headers=h, json={"profile": prof})).status_code == 200
        yield c, h, database


EXERCISE = {"activity": "Walking", "duration_min": 30, "calories_burned": 120, "activity_key": "walking", "intensity": None, "met": 3.5, "source": "manual"}


@pytest.mark.asyncio
async def test_duplicate_social_post_race_does_not_fail_the_log(api, monkeypatch):
    c, h, database = api
    coll_cls = type(database.social_posts)
    real_insert = coll_cls.insert_one
    calls = {"n": 0}

    async def racing_insert(self, doc, *a, **k):
        if self.name != "social_posts":
            return await real_insert(self, doc, *a, **k)
        calls["n"] += 1
        if calls["n"] == 1:  # simulate the other request winning the unique-index race
            await real_insert(self, doc)
            raise DuplicateKeyError("E11000 duplicate key error dedupe_key_1")
        return await real_insert(self, doc, *a, **k)

    monkeypatch.setattr(coll_cls, "insert_one", racing_insert)
    r = await c.post("/api/exercise", headers=h, json=EXERCISE)
    assert r.status_code == 201, r.text
    assert "move_1" in [a["id"] for a in r.json()["unlocked"]]
    assert calls["n"] >= 1, "race was not exercised"
    assert len((await c.get("/api/exercise", headers=h)).json()["items"]) == 1
    assert await database.social_posts.count_documents({"kind": "achievement"}) >= 1


@pytest.mark.asyncio
async def test_emit_post_swallows_duplicate_key_only(api, monkeypatch):
    _, _, database = api
    user = await database.users.find_one({"email": "race@example.com"})
    coll_cls = type(database.social_posts)

    async def boom(self, *a, **k):
        raise DuplicateKeyError("dup")
    monkeypatch.setattr(coll_cls, "insert_one", boom)
    await nutrition.emit_post(user, "achievement", "x", 0, {"key": "k1"})  # must not raise

    async def other(self, *a, **k):
        raise RuntimeError("db down")
    monkeypatch.setattr(coll_cls, "insert_one", other)
    with pytest.raises(RuntimeError):
        await nutrition.emit_post(user, "achievement", "x", 0, {"key": "k2"})


@pytest.mark.asyncio
async def test_parallel_exercise_logs_all_succeed(api):
    c, h, _ = api
    rs = await asyncio.gather(*[c.post("/api/exercise", headers=h, json=EXERCISE) for _ in range(5)])
    assert [r.status_code for r in rs] == [201] * 5
    assert len((await c.get("/api/exercise", headers=h)).json()["items"]) == 5
