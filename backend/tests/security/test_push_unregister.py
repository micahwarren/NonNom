"""Regression (16-duplicate-notifications bug): server reminders are deduped per (user, kind, day) however often the
scheduler ticks, and DELETE /api/register-push (called on sign-out) stops server reminders for that account until it
registers again — without touching preferences or the other account on the device."""
from datetime import datetime, timezone

import pytest
from bson import ObjectId
from fastapi import FastAPI
import httpx

import push
import routes_auth

pytestmark = pytest.mark.asyncio


async def signup(client, email):
    r = await client.post("/api/auth/signup", json={"email": email, "password": "pw-123456", "name": "T", "accept_terms": True})
    assert r.status_code == 201, r.text
    return ObjectId(r.json()["user"]["id"]), {"Authorization": "Bearer " + r.json()["access_token"]}


@pytest.fixture
def push_client(harness):
    app = FastAPI()
    app.include_router(routes_auth.router, prefix="/api")
    app.include_router(push.router, prefix="/api")
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_unregister_stops_server_reminders_and_login_reregisters(harness, push_client, monkeypatch):
    _, database, _ = harness
    sent = []
    async def fake_send(recipients, data, idempotency_key=None):
        sent.append((tuple(recipients), data["title"], idempotency_key))
    monkeypatch.setattr(push, "send_push", fake_send)
    # fake relay registration (no network); unregister never calls the relay
    monkeypatch.setattr(push._client, "post", _ok_post)
    await push.ensure_indexes()
    # pin the clock inside the 20:30 streak window, UTC device
    at = datetime(2026, 6, 10, 20, 35, tzinfo=timezone.utc)
    monkeypatch.setattr(push, "local_now", lambda tz: at)
    monkeypatch.setattr(push, "local_today", lambda tz: at.date())

    async with push_client as c:
        a, ah = await signup(c, "a@example.com")
        b, bh = await signup(c, "b@example.com")
        for uid, h in ((a, ah), (b, bh)):
            r = await c.post("/api/register-push", headers=h, json={"user_id": str(uid), "platform": "ios", "device_token": "tok"})
            assert r.status_code == 201, r.text
        await database.users.update_many({}, {"$set": {"notifications": {"streak": True}, "streak_days": 3}})

        # scheduler ticks every 5 min inside a 20-min window: exactly ONE streak push per user per day, never 4
        for _ in range(4):
            await push.reminder_tick()
        assert sorted(sent) == sorted([((str(a),), "Nom is waiting! 🔥", f"{a}:streak:2026-06-10"), ((str(b),), "Nom is waiting! 🔥", f"{b}:streak:2026-06-10")])
        assert await database.push_log.count_documents({"kind": "streak"}) == 2

        # User A signs out on this device → A's server reminders stop; B (still signed in elsewhere) is untouched
        sent.clear()
        await database.push_log.delete_many({})
        assert (await c.delete("/api/register-push", headers=ah)).status_code == 200
        ua = await database.users.find_one({"_id": a})
        assert "push_registered_at" not in ua and ua["notifications"] == {"streak": True}  # prefs preserved
        await push.reminder_tick()
        assert [r for r, *_ in sent] == [(str(b),)]
        assert await push.notify_user_id(a, "streak", "t", "m") is False

        # A signs back in → POST /register-push resumes reminders normally
        r = await c.post("/api/register-push", headers=ah, json={"user_id": str(a), "platform": "ios", "device_token": "tok2"})
        assert r.status_code == 201
        sent.clear()
        await database.push_log.delete_many({})
        await push.reminder_tick()
        assert sorted(r for r, *_ in sent) == sorted([(str(a),), (str(b),)])

        # unauthenticated / deleted-account sign-out is a clean 401 (frontend swallows it)
        assert (await c.delete("/api/register-push")).status_code == 401
        assert (await c.delete("/api/me", headers=bh)).status_code == 200
        assert (await c.delete("/api/register-push", headers=bh)).status_code == 401


class _Resp:
    status_code = 200
    def raise_for_status(self):
        return None


async def _ok_post(url, json=None):
    assert url == "/api/v1/push/users/register"
    return _Resp()
