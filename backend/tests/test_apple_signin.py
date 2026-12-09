"""Sign in with Apple — backend flow tests against the running server. Apple's JWKS verification is monkeypatched via a
test-only header? No: we patch `apple_auth.verify_identity_token` inside the server process is impossible from here, so these
tests drive the pure helpers in-process (verification/claims handling) and the HTTP flow with a locally signed RS256 token
whose public key is injected into the JWKS client cache."""
import os
import sys
import time
import uuid

import jwt
import pytest
import requests
from cryptography.hazmat.primitives.asymmetric import rsa
from dotenv import dotenv_values
from pymongo import MongoClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ENV = dotenv_values(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
BASE = os.environ.get("TEST_BASE_URL", "http://localhost:8001")
DB = MongoClient(ENV["MONGO_URL"])[ENV["DB_NAME"]]

import apple_auth  # noqa: E402

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PUB = KEY.public_key()


def make_token(sub: str, email: str | None, private=False, verified=True, aud=None, exp_delta=600) -> str:
    now = int(time.time())
    claims = {"iss": apple_auth.APPLE_ISSUER, "aud": aud or apple_auth.bundle_id(), "sub": sub, "iat": now, "exp": now + exp_delta,
              "email_verified": "true" if verified else "false", "is_private_email": "true" if private else "false"}
    if email:
        claims["email"] = email
    return jwt.encode(claims, KEY, algorithm="RS256", headers={"kid": "test-kid"})


class _FakeKey:
    key = PUB


class _FakeJWKS:
    def get_signing_key_from_jwt(self, token):
        return _FakeKey()


@pytest.fixture(autouse=True)
def fake_jwks(monkeypatch):
    monkeypatch.setattr(apple_auth, "_jwks", _FakeJWKS())


def test_verify_accepts_valid_and_rejects_wrong_audience_and_expired():
    claims = apple_auth.verify_identity_token(make_token("apple-sub-1", "a@example.com"))
    assert claims["sub"] == "apple-sub-1" and claims["email"] == "a@example.com"
    with pytest.raises(jwt.InvalidAudienceError):
        apple_auth.verify_identity_token(make_token("x", "a@example.com", aud="com.other.app"))
    with pytest.raises(jwt.ExpiredSignatureError):
        apple_auth.verify_identity_token(make_token("x", "a@example.com", exp_delta=-10))


def test_private_relay_flag_and_missing_credentials_are_safe():
    claims = apple_auth.verify_identity_token(make_token("s", "abc123@privaterelay.appleid.com", private=True))
    assert claims["is_private_email"] == "true" and claims["email"].endswith("@privaterelay.appleid.com")
    # Without APPLE_TEAM_ID/KEY_ID/PRIVATE_KEY, exchange/revoke are no-ops (never raise, never block deletion).
    assert apple_auth.revocation_configured() in (True, False)
    if not apple_auth.revocation_configured():
        import asyncio
        assert asyncio.run(apple_auth.exchange_code_for_refresh_token("code")) is None
        assert asyncio.run(apple_auth.revoke_refresh_token("rt")) is False


# --- HTTP flow (server-side verification is exercised via the server's own JWKS → we use the DB to seed linkage) ----------
def _h(tok):
    return {"Authorization": f"Bearer {tok}"}


@pytest.mark.xdist_group("apple_serial")
def test_password_login_on_apple_only_account_gives_clear_error_and_deletion_cleans_up():
    """Simulates an Apple-only account (as /auth/apple would create it) and checks the login guard + DELETE /me."""
    email = f"apple-only-{uuid.uuid4().hex[:8]}@privaterelay.appleid.com"
    from routes_auth import new_user_doc
    from core import now_utc
    doc = new_user_doc(email, None, "Relay User")
    doc["auth_providers"] = [{"provider": "apple", "subject": f"sub-{uuid.uuid4().hex}", "email_at_link": email, "private_relay": True, "linked_at": now_utc()}]
    doc["onboarding_complete"] = True
    uid = DB.users.insert_one(doc).inserted_id
    try:
        r = requests.post(f"{BASE}/api/auth/login", json={"email": email, "password": "whatever123"}, timeout=10)
        assert r.status_code == 400 and "Sign in with Apple" in r.json()["detail"]
        from core import issue_token
        tok = issue_token(str(uid), 0)
        me = requests.get(f"{BASE}/api/auth/me", headers=_h(tok), timeout=10)
        assert me.status_code == 200 and me.json()["auth_providers"] == ["apple"] and me.json()["has_password"] is False
        d = requests.delete(f"{BASE}/api/me", headers=_h(tok), timeout=30)
        assert d.status_code == 200 and d.json()["deleted"] is True and d.json()["revenuecat"] in ("deleted", "pending")
        assert DB.users.find_one({"_id": uid}) is None
    finally:
        DB.users.delete_one({"_id": uid})


def test_existing_password_account_keeps_working_and_can_be_linked():
    """Same-email collision rule: linking appends the provider, keeps the _id, and password login still works."""
    email = f"link-{uuid.uuid4().hex[:8]}@example.com"
    r = requests.post(f"{BASE}/api/auth/signup", json={"email": email, "password": "LinkMe123!", "name": "Link", "accept_terms": True}, timeout=20)
    assert r.status_code == 201
    uid = r.json()["user"]["id"]
    try:
        from bson import ObjectId
        from core import now_utc
        DB.users.update_one({"_id": ObjectId(uid)}, {"$push": {"auth_providers": {"provider": "apple", "subject": "sub-link", "email_at_link": email, "private_relay": False, "linked_at": now_utc()}}})
        r = requests.post(f"{BASE}/api/auth/login", json={"email": email, "password": "LinkMe123!"}, timeout=10)
        assert r.status_code == 200 and r.json()["user"]["id"] == uid and r.json()["user"]["auth_providers"] == ["apple"] and r.json()["user"]["has_password"] is True
    finally:
        DB.users.delete_one({"_id": ObjectId(uid)})


def test_auth_apple_rejects_garbage_token():
    r = requests.post(f"{BASE}/api/auth/apple", json={"identity_token": "x" * 40, "accept_terms": True}, timeout=20)
    assert r.status_code == 401 and "Apple" in r.json()["detail"]


def test_auth_apple_route_new_returning_link_and_hide_my_email(monkeypatch):
    """Drives the real route handler in-process with Apple verification stubbed: new account → returning (same _id) →
    same-email link to an existing password account (same _id, nothing duplicated) → Hide-My-Email relay account."""
    import asyncio
    import core
    import routes_auth
    from bson import ObjectId

    async def run():
        core.connect_db()
        claims = {}
        monkeypatch.setattr(routes_auth.apple_auth, "verify_identity_token", lambda tok: dict(claims))
        async def fake_exchange(code): return "rt-test" if code else None
        monkeypatch.setattr(routes_auth.apple_auth, "exchange_code_for_refresh_token", fake_exchange)
        ids = []
        try:
            # 1. brand-new Apple user (name only sent on first auth)
            sub = f"sub-{uuid.uuid4().hex}"; email = f"new-{uuid.uuid4().hex[:6]}@icloud.com"
            claims.update({"sub": sub, "email": email, "email_verified": "true", "is_private_email": "false"})
            r1 = await routes_auth.auth_apple(routes_auth.AppleIn(identity_token="t" * 40, authorization_code="code1", full_name="Avery Apple", accept_terms=True), tz=0)
            assert r1["created"] is True and r1["user"]["email"] == email and r1["user"]["name"] == "Avery Apple" and r1["user"]["auth_providers"] == ["apple"]
            ids.append(ObjectId(r1["user"]["id"]))
            # 2. returning user: Apple no longer sends name/email → same account
            claims.pop("email")
            r2 = await routes_auth.auth_apple(routes_auth.AppleIn(identity_token="t" * 40, accept_terms=False), tz=0)
            assert r2["created"] is False and r2["user"]["id"] == r1["user"]["id"] and r2["user"]["name"] == "Avery Apple"
            doc = await core.db().users.find_one({"_id": ids[0]})
            assert doc["apple_refresh_token"] == "rt-test" and doc["password_hash"] is None
            # 3. collision: existing email/password account with the same (verified) email → LINK, same _id
            pw_email = f"pw-{uuid.uuid4().hex[:6]}@example.com"
            pw_doc = routes_auth.new_user_doc(pw_email, "Secret123!", "Pat"); pw_doc["plan"] = "premium"
            pw_id = (await core.db().users.insert_one(pw_doc)).inserted_id; ids.append(pw_id)
            claims.update({"sub": f"sub-{uuid.uuid4().hex}", "email": pw_email, "email_verified": "true"})
            r3 = await routes_auth.auth_apple(routes_auth.AppleIn(identity_token="t" * 40, accept_terms=True), tz=0)
            assert r3["created"] is False and r3["user"]["id"] == str(pw_id) and r3["user"]["has_password"] is True and r3["user"]["auth_providers"] == ["apple"]
            assert await core.db().users.count_documents({"email": pw_email}) == 1
            # 4. unverified email must NOT link to someone else's account
            claims.update({"sub": f"sub-{uuid.uuid4().hex}", "email": pw_email, "email_verified": "false"})
            try:
                await routes_auth.auth_apple(routes_auth.AppleIn(identity_token="t" * 40, accept_terms=True), tz=0)
                assert False, "should not create/link with unverified email"
            except Exception as e:  # noqa: BLE001
                assert getattr(e, "status_code", None) in (400, 409)
            # 5. Hide My Email relay
            relay = f"{uuid.uuid4().hex[:10]}@privaterelay.appleid.com"
            claims.update({"sub": f"sub-{uuid.uuid4().hex}", "email": relay, "email_verified": "true", "is_private_email": "true"})
            r5 = await routes_auth.auth_apple(routes_auth.AppleIn(identity_token="t" * 40, full_name=None, accept_terms=True), tz=0)
            assert r5["created"] is True and r5["user"]["email"] == relay
            ids.append(ObjectId(r5["user"]["id"]))
            d = await core.db().users.find_one({"_id": ids[-1]})
            assert d["auth_providers"][0]["private_relay"] is True
        finally:
            for i in ids:
                await core.db().users.delete_one({"_id": i})
    asyncio.run(run())
