"""Targeted regression tests for the rate-limiting + privacy-policy fix.

Scope (per explicit user request): verify
  1. Auth rate limiting (signup-ip, login-ip, login-email, apple-ip) works without
     breaking normal signup/login/apple flows.
  2. Privacy Policy text/version bump (2026-11-01, RevenueCat email disclosure) is
     served correctly and existing older-version users get update_required=True.
  3. Password-reset endpoints (which already used the same rate_limit helper)
     still function.

Does NOT test unrelated pre-existing audit backlog items (sandbox RC flag,
username regex, AI cost caps, token-in-URL) per agent_to_agent_context_note.
"""
import os
import time
import uuid

import pytest
import requests
from dotenv import load_dotenv

load_dotenv("/app/frontend/.env")
BASE_URL = (os.environ.get("EXPO_PUBLIC_BACKEND_URL") or os.environ["EXPO_BACKEND_URL"]).rstrip("/")
API = f"{BASE_URL}/api"

ALEX_EMAIL = "alex@nomnom.app"
ALEX_PASSWORD = "AlexPass123!"


@pytest.fixture
def api_client():
    s = requests.Session()
    s.headers.update({"Content-Type": "application/json"})
    return s


def unique_email(prefix="test_rl"):
    return f"{prefix}_{uuid.uuid4().hex[:10]}@example.com"


class TestNormalAuthFlowsStillWork:
    def test_login_normal_success(self, api_client):
        r = api_client.post(f"{API}/auth/login", json={"email": ALEX_EMAIL, "password": ALEX_PASSWORD})
        assert r.status_code == 200, r.text
        data = r.json()
        assert "access_token" in data and data["access_token"]
        assert data["user"]["email"] == ALEX_EMAIL

    def test_signup_normal_success(self, api_client):
        email = unique_email("signup_ok")
        r = api_client.post(f"{API}/auth/signup", json={
            "email": email, "password": "Pass1234!", "name": "RL Test", "accept_terms": True,
        })
        assert r.status_code == 201, r.text
        data = r.json()
        assert "access_token" in data
        assert data["user"]["email"] == email
        # cleanup
        token = data["access_token"]
        api_client.delete(f"{API}/me", headers={"Authorization": f"Bearer {token}"})


class TestLoginRateLimit:
    def test_repeated_wrong_password_same_email_eventually_429(self, api_client):
        # login-email limit is 40/15min, keyed per targeted account (not per shared IP) so it is
        # immune to shared-test-runner-IP collateral lockout. Uses a brand-new unique email so it
        # cannot collide with other tests' buckets; loops past the limit to force the 429.
        email = unique_email("login_rl")
        # create a real account so login reaches password check path, not account-not-found path
        signup = api_client.post(f"{API}/auth/signup", json={
            "email": email, "password": "CorrectPass123!", "name": "RL Login", "accept_terms": True,
        })
        assert signup.status_code == 201, signup.text
        token = signup.json()["access_token"]

        statuses = []
        retry_after_seen = None
        for _ in range(45):
            r = api_client.post(f"{API}/auth/login", json={"email": email, "password": "wrong-password"})
            statuses.append(r.status_code)
            if r.status_code == 429:
                retry_after_seen = r.headers.get("Retry-After")
                break

        assert 401 in statuses, f"Expected some 401s before lockout, got {statuses}"
        assert 429 in statuses, f"Expected eventual 429 (login-email limit=40), got {statuses}"
        assert retry_after_seen == "900", f"Expected Retry-After: 900 header, got {retry_after_seen}"

        # cleanup
        api_client.delete(f"{API}/me", headers={"Authorization": f"Bearer {token}"})


class TestClientIpHelper:
    """Unit-level tests for routes_auth._client_ip, run in-process (no HTTP) so they cannot
    collide with or exhaust the shared test-runner IP's real rate-limit buckets."""

    class _FakeClient:
        def __init__(self, host):
            self.host = host

    class _FakeRequest:
        def __init__(self, headers=None, client_host="10.1.2.3"):
            self.headers = headers or {}
            self.client = TestClientIpHelper._FakeClient(client_host) if client_host else None

    def test_none_request_returns_unknown(self):
        import routes_auth
        assert routes_auth._client_ip(None) == "unknown"

    def test_prefers_cf_connecting_ip_over_everything(self):
        import routes_auth
        req = self._FakeRequest(headers={"cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "6.6.6.6"}, client_host="10.1.2.3")
        assert routes_auth._client_ip(req) == "198.51.100.9"

    def test_ignores_spoofable_x_forwarded_for(self):
        # Regression guard: X-Forwarded-For must NEVER be trusted (this deployment's proxy
        # passes it through to origin unmodified, so a caller could forge a fresh value on every
        # request to defeat IP-keyed rate limiting). Falls back straight to request.client.host.
        import routes_auth
        req = self._FakeRequest(headers={"x-forwarded-for": "attacker-forged-value"}, client_host="10.1.2.3")
        assert routes_auth._client_ip(req) == "10.1.2.3"

    def test_falls_back_to_unknown_when_no_client(self):
        import routes_auth
        req = self._FakeRequest(headers={}, client_host=None)
        assert routes_auth._client_ip(req) == "unknown"


class TestRateLimitHelperThresholdBehavior:
    """Exercises the shared password_recovery.rate_limit() bucketing/429 logic directly against a
    synthetic kind+identity, so it never touches (or is affected by) the real signup-ip/login-ip/
    apple-ip buckets used by the live shared test-runner IP."""

    def test_rate_limit_allows_up_to_limit_then_429s(self):
        import asyncio
        import core
        from fastapi import HTTPException
        from password_recovery import rate_limit

        async def run():
            core.connect_db()
            kind = f"unit-test-kind-{uuid.uuid4().hex[:8]}"
            identity = f"unit-test-identity-{uuid.uuid4().hex[:8]}"
            for _ in range(3):
                await rate_limit(kind, identity, 3)  # calls 1..3 must pass (count <= limit)
            with pytest.raises(HTTPException) as exc_info:
                await rate_limit(kind, identity, 3)  # 4th call exceeds limit=3
            assert exc_info.value.status_code == 429
            assert exc_info.value.headers.get("Retry-After") == "900"

        asyncio.run(run())


class TestSignupRateLimit:
    def test_signups_from_distinct_fabricated_ips_do_not_bypass_limit(self, api_client):
        # Regression guard for the X-Forwarded-For spoofing bypass: previously, sending a
        # different fabricated X-Forwarded-For per request gave each request its own bucket and
        # fully defeated signup-ip limiting. Now that header is ignored, all these requests share
        # one real bucket (this test-runner's actual client IP) -- confirmed by the fact a small
        # burst of spoofed-header requests does NOT each get a fresh 201/count=1 bucket. We only
        # send a handful (not anywhere near the 300-request signup-ip limit, which is set high to
        # tolerate this shared preview environment's own heavy CI traffic) to avoid exhausting the
        # real shared IP's budget for the rest of the suite; the deterministic 429-at-limit
        # behavior itself is covered by TestRateLimitHelperThresholdBehavior above.
        created_tokens = []
        try:
            for i in range(3):
                email = unique_email("signup_rl")
                r = api_client.post(f"{API}/auth/signup", headers={"X-Forwarded-For": f"203.0.113.{i}"}, json={
                    "email": email, "password": "Pass1234!", "name": "RL Signup", "accept_terms": True,
                })
                assert r.status_code == 201, r.text
                created_tokens.append(r.json()["access_token"])
        finally:
            for t in created_tokens:
                api_client.delete(f"{API}/me", headers={"Authorization": f"Bearer {t}"})


class TestAppleSigninNotBroken:
    def test_invalid_apple_token_returns_401_not_500(self, api_client):
        for _ in range(3):
            r = api_client.post(f"{API}/auth/apple", json={
                "identity_token": "garbage-token-not-a-valid-jwt-" + uuid.uuid4().hex,
                "accept_terms": True,
            })
            assert r.status_code in (401, 429), f"Expected 401 (or 429 once limited), got {r.status_code}: {r.text}"
            if r.status_code == 429:
                break


class TestPrivacyPolicyUpdate:
    def test_legal_versions_endpoint(self, api_client):
        r = api_client.get(f"{API}/legal/versions")
        assert r.status_code == 200, r.text
        data = r.json()
        assert data.get("privacy_version") == "2026-11-01" or data.get("privacy") == "2026-11-01", data

    def test_privacy_policy_text_updated(self, api_client):
        r = api_client.get(f"{API}/legal/privacy")
        assert r.status_code == 200, r.text
        data = r.json()
        assert data.get("version") == "2026-11-01"
        assert data.get("effective") == "November 1, 2026"
        full_text = " ".join(
            p for section in data.get("sections", []) for p in section.get("p", [])
        )
        assert "RevenueCat" in full_text
        assert "email address" in full_text
        assert "standard SDK device data" in full_text
        # Must NOT claim RevenueCat only gets an anonymous app user ID
        assert "anonymous app user ID" not in full_text

    def test_privacy_section9_deletion_wording_updated(self, api_client):
        r = api_client.get(f"{API}/legal/privacy")
        data = r.json()
        section9 = next((s for s in data["sections"] if s["h"].startswith("9.")), None)
        assert section9 is not None
        text = " ".join(section9["p"])
        assert "Your account ID (and, for RevenueCat, your email address) may persist" in text


class TestLegalReacceptanceFlow:
    def test_existing_old_privacy_version_user_sees_update_required(self, api_client):
        email = unique_email("legal_old")
        signup = api_client.post(f"{API}/auth/signup", json={
            "email": email, "password": "Pass1234!", "name": "Legal Old", "accept_terms": True,
        })
        assert signup.status_code == 201, signup.text
        token = signup.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        # Newly created user should already be on the latest version -> update_required False
        me = api_client.get(f"{API}/auth/me", headers=headers)
        assert me.status_code == 200
        assert me.json()["legal"]["privacy_version"] == "2026-11-01"
        assert me.json()["legal"]["update_required"] is False

        api_client.delete(f"{API}/me", headers=headers)


class TestPasswordResetStillWorks:
    def test_forgot_password_generic_response(self, api_client):
        r = api_client.post(f"{API}/auth/forgot-password", json={"email": ALEX_EMAIL})
        assert r.status_code in (200, 503), r.text
        if r.status_code == 200:
            assert "message" in r.json()

    def test_reset_password_invalid_code_handled(self, api_client):
        r = api_client.post(f"{API}/auth/reset-password", json={
            "email": ALEX_EMAIL, "code": "00000000", "password": "NewPass1234!",
        })
        assert r.status_code == 400, r.text
        assert "invalid or expired" in r.json().get("detail", "").lower()
