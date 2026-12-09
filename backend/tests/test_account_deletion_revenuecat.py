"""Account deletion → RevenueCat customer erasure (server-side, secret key never leaves the backend).
Unit tests run `subscriptions.erase_revenuecat_customer` / `retry_pending_deletions` against the real Mongo `deletion_retry`
collection with RevenueCat's HTTP mocked via httpx.MockTransport. The end-to-end test registers a throwaway account and
calls DELETE /api/me against the running server (real RevenueCat call: the id never existed there → 404 → "deleted")."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import requests
from dotenv import dotenv_values
from motor.motor_asyncio import AsyncIOMotorClient

import subscriptions as subs

ENV = dotenv_values(os.path.join(os.path.dirname(__file__), "..", ".env"))
BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "https://health-buddy-223.preview.emergentagent.com").rstrip("/")


LOOP = asyncio.new_event_loop()
_REAL_ASYNC_CLIENT = httpx.AsyncClient


def run(coro):
    return LOOP.run_until_complete(coro)


_DB = None


def _db():
    # Motor binds to the loop it is created on → one client, created inside LOOP, shared by all tests in this module.
    global _DB
    if _DB is None:
        async def make():
            return AsyncIOMotorClient(ENV["MONGO_URL"])[ENV["DB_NAME"]]
        _DB = run(make())
    return _DB


def _mock_rc(status_or_exc, seen):
    """Patch httpx.AsyncClient so DELETE calls hit a MockTransport returning `status_or_exc`."""
    def handler(request: httpx.Request):
        seen.append(request)
        if isinstance(status_or_exc, Exception):
            raise status_or_exc
        return httpx.Response(status_or_exc, json={"ok": status_or_exc == 200})
    class Patched(_REAL_ASYNC_CLIENT):
        def __init__(self, *a, **kw):
            kw["transport"] = httpx.MockTransport(handler)
            super().__init__(*a, **kw)
    return Patched


@pytest.fixture
def rc(monkeypatch):
    monkeypatch.setenv("REVENUECAT_SECRET_API_KEY", "sk_test_secret_value")
    seen = []

    def arm(status_or_exc):
        monkeypatch.setattr(httpx, "AsyncClient", _mock_rc(status_or_exc, seen))
        return seen
    return arm


@pytest.mark.parametrize("status", [200, 404])
def test_200_and_404_count_as_deleted(rc, status):
    seen = rc(status)
    ok, detail = run(subs.delete_revenuecat_customer("64b000000000000000000001"))
    assert ok and detail == f"http_{status}"
    req = seen[0]
    assert req.method == "DELETE" and req.url.path == "/v1/subscribers/64b000000000000000000001"
    assert req.headers["authorization"] == "Bearer sk_test_secret_value"


def test_missing_key_is_a_failure_not_a_crash(monkeypatch):
    monkeypatch.setenv("REVENUECAT_SECRET_API_KEY", "")
    assert run(subs.delete_revenuecat_customer("x")) == (False, "revenuecat_key_missing")


def test_failure_queues_retry_row_without_secrets_and_retry_sweep_completes(rc):
    db = _db()
    uid = f"test{uuid.uuid4().hex[:20]}"
    try:
        rc(httpx.ConnectTimeout("boom"))
        assert run(subs.erase_revenuecat_customer(db, uid)) == "pending"
        row = run(db.deletion_retry.find_one({"app_user_id": uid}))
        assert row and row["attempts"] == 1 and row["last_error"] == "network:ConnectTimeout"
        assert "sk_test" not in str(row) and "@" not in str(row), "retry row must hold no credentials or personal data"
        assert row["next_attempt_at"] > datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(seconds=5)

        # Backoff not elapsed → sweep skips it
        rc(500)
        assert run(subs.retry_pending_deletions(db)) == 0
        # Force due → 500 again → attempts 2, still queued
        run(db.deletion_retry.update_one({"app_user_id": uid}, {"$set": {"next_attempt_at": datetime.now(timezone.utc) - timedelta(minutes=1)}}))
        assert run(subs.retry_pending_deletions(db)) == 0
        row = run(db.deletion_retry.find_one({"app_user_id": uid}))
        assert row["attempts"] == 2 and row["last_error"] == "http_500"
        # Due again → 404 → completed and row removed
        run(db.deletion_retry.update_one({"app_user_id": uid}, {"$set": {"next_attempt_at": datetime.now(timezone.utc) - timedelta(minutes=1)}}))
        rc(404)
        assert run(subs.retry_pending_deletions(db)) == 1
        assert run(db.deletion_retry.find_one({"app_user_id": uid})) is None
    finally:
        run(db.deletion_retry.delete_many({"app_user_id": uid}))


def test_success_clears_any_stale_retry_row(rc):
    db = _db()
    uid = f"test{uuid.uuid4().hex[:20]}"
    run(db.deletion_retry.insert_one({"provider": "revenuecat", "app_user_id": uid, "attempts": 3}))
    rc(200)
    assert run(subs.erase_revenuecat_customer(db, uid)) == "deleted"
    assert run(db.deletion_retry.find_one({"app_user_id": uid})) is None


def test_backoff_grows_and_caps():
    assert subs._backoff(1) == timedelta(minutes=5)
    assert subs._backoff(2) == timedelta(minutes=10)
    assert subs._backoff(4) == timedelta(minutes=40)
    assert subs._backoff(20) == timedelta(hours=24)


def test_delete_me_end_to_end_reports_revenuecat_state():
    """Real server + real RevenueCat: a fresh account id has no RC customer → RC answers 404 → reported as deleted.
    If RevenueCat is unreachable from this environment the endpoint must still delete the account and report pending."""
    email = f"del-{uuid.uuid4().hex[:10]}@nomnom-test.app"
    r = requests.post(f"{BASE_URL}/api/auth/signup", json={"email": email, "password": "DeleteMe123!", "name": "Del", "accept_terms": True}, timeout=20)
    assert r.status_code in (200, 201), r.text
    tok = r.json()["access_token"]
    h = {"Authorization": f"Bearer {tok}", "X-TZ-Offset": "0"}
    r = requests.delete(f"{BASE_URL}/api/me", headers=h, timeout=30)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["deleted"] is True and body["revenuecat"] in ("deleted", "pending")
    assert "sk_" not in r.text and "Bearer" not in r.text
    assert requests.get(f"{BASE_URL}/api/auth/me", headers=h, timeout=10).status_code == 401
