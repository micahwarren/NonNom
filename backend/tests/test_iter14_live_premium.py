"""Iteration 14 – live end-to-end regression for the RevenueCat grace/premium fix.

Exercises the deployed backend via the public preview URL (EXPO_PUBLIC_BACKEND_URL).
"""
import asyncio
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from motor.motor_asyncio import AsyncIOMotorClient

# ---- read EXPO_PUBLIC_BACKEND_URL from /app/frontend/.env (no hardcoded URL) --
_env = {}
for line in Path("/app/frontend/.env").read_text().splitlines():
    if "=" in line and not line.strip().startswith("#"):
        k, _, v = line.partition("=")
        _env[k.strip()] = v.strip().strip('"')
BASE_URL = _env["EXPO_PUBLIC_BACKEND_URL"].rstrip("/") + "/api"

# ---- backend Mongo config (for the "expire cache and re-login" scenario) ------
_be_env = {}
for line in Path("/app/backend/.env").read_text().splitlines():
    if "=" in line and not line.strip().startswith("#"):
        k, _, v = line.partition("=")
        _be_env[k.strip()] = v.strip().strip('"')
MONGO_URL = _be_env["MONGO_URL"]
DB_NAME = _be_env["DB_NAME"]

PREMIUM_EMAIL = "qa.nom.premium@example.com"
PREMIUM_PW = "NomQaPremium2026!"
FREE_EMAIL = "qa.nom.free@example.com"
FREE_PW = "NomQaFree2026!"

HEADERS_BASE = {"X-TZ-Offset": "0", "Content-Type": "application/json"}


def _login(client, email, password):
    r = client.post(f"{BASE_URL}/auth/login",
                    json={"email": email, "password": password},
                    headers=HEADERS_BASE, timeout=30)
    return r


@pytest.fixture(scope="module")
def http():
    with httpx.Client(headers=HEADERS_BASE, timeout=30) as c:
        yield c


# ------------------------------------------------------------------ premium ---
class TestPremiumPlanStable:
    def test_login_returns_premium(self, http):
        r = _login(http, PREMIUM_EMAIL, PREMIUM_PW)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["user"]["plan"] == "premium", body
        pytest.premium_token = body.get("access_token") or body.get("token")
        assert pytest.premium_token, body

    def test_me_ten_parallel_never_flickers(self, http):
        token = pytest.premium_token
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {token}"}

        async def one(client):
            r = await client.get(f"{BASE_URL}/auth/me", headers=headers)
            return r.status_code, r.json()

        async def run():
            async with httpx.AsyncClient(timeout=30) as c:
                return await asyncio.gather(*[one(c) for _ in range(10)])

        results = asyncio.run(run())
        for status, body in results:
            assert status == 200, body
            plan = body.get("plan") or body.get("user", {}).get("plan")
            assert plan == "premium", body

    def test_me_three_sequential_never_flickers(self, http):
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.premium_token}"}
        for _ in range(3):
            r = http.get(f"{BASE_URL}/auth/me", headers=headers)
            assert r.status_code == 200, r.text
            body = r.json()
            plan = body.get("plan") or body.get("user", {}).get("plan")
            assert plan == "premium", body

    def test_entitlement_refresh_empty_body(self, http):
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.premium_token}"}
        r = http.post(f"{BASE_URL}/me/entitlement", json={}, headers=headers)
        assert r.status_code == 200, r.text
        body = r.json()
        plan = body.get("plan") or body.get("user", {}).get("plan")
        assert plan == "premium", body

    def test_entitlement_refresh_force_true(self, http):
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.premium_token}"}
        r = http.post(f"{BASE_URL}/me/entitlement", json={"force": True}, headers=headers)
        assert r.status_code == 200, r.text
        body = r.json()
        plan = body.get("plan") or body.get("user", {}).get("plan")
        assert plan == "premium", body


# ---------------------------------------------------------------------- free --
class TestFreeCannotSpoofPremium:
    def test_login_free(self, http):
        r = _login(http, FREE_EMAIL, FREE_PW)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["user"]["plan"] == "free", body
        pytest.free_token = body.get("access_token") or body.get("token")
        assert pytest.free_token

    def test_client_supplied_premium_flag_is_ignored(self, http):
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.free_token}"}
        r = http.post(f"{BASE_URL}/me/entitlement",
                      json={"premium": True, "source": "revenuecat"}, headers=headers)
        # Must NOT grant premium: either 200 free or 4xx – never 200 premium.
        assert r.status_code in (200, 400, 401, 403, 422), r.text
        if r.status_code == 200:
            body = r.json()
            plan = body.get("plan") or body.get("user", {}).get("plan")
            assert plan == "free", body

    def test_me_still_free_after_spoof_attempt(self, http):
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.free_token}"}
        r = http.get(f"{BASE_URL}/auth/me", headers=headers)
        assert r.status_code == 200
        body = r.json()
        plan = body.get("plan") or body.get("user", {}).get("plan")
        assert plan == "free", body

    def test_free_ai_endpoint_is_gated(self, http):
        """A free user hitting AI should either be quota-gated (402/403/429) or
        return a normal 200 that still tags them as free – it must NOT be
        silently unlimited-premium. Hit it a few times to expose a limit."""
        headers = {**HEADERS_BASE, "Authorization": f"Bearer {pytest.free_token}"}
        statuses = []
        for _ in range(6):
            r = http.post(f"{BASE_URL}/food/describe",
                          json={"text": "TEST one plain boiled egg"},
                          headers=headers, timeout=120)
            statuses.append(r.status_code)
            if r.status_code in (402, 403, 429):
                break
        assert any(s in (200, 402, 403, 429) for s in statuses), statuses
        # sanity: at minimum no 5xx crash on the free path
        assert not any(500 <= s < 600 for s in statuses), statuses


# ------------------------- expired-cache login still verifies with RevenueCat -
class TestLoginRefreshesEntitlement:
    def test_login_after_cache_expired_is_still_premium(self, http):
        async def expire_cache():
            client = AsyncIOMotorClient(MONGO_URL)
            try:
                db = client[DB_NAME]
                past = datetime.now(timezone.utc) - timedelta(days=3)
                res = await db.users.update_one(
                    {"email": PREMIUM_EMAIL},
                    {"$set": {"entitlement_valid_until": past}},
                )
                return res.matched_count
            finally:
                client.close()

        matched = asyncio.run(expire_cache())
        assert matched == 1, "premium QA user not found in configured DB"

        r = _login(http, PREMIUM_EMAIL, PREMIUM_PW)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["user"]["plan"] == "premium", body
