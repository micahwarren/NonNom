"""Sign in with Apple — server-side verification of the identity token, optional code exchange for a refresh token
(needed to revoke the grant when the account is deleted, App Store guideline 5.1.1(v)).

Data we receive from Apple (and what we keep):
  identity token claims → `sub` (stable Apple user id; stored in users.auth_providers), `email` + `email_verified` +
  `is_private_email` (stored as the account email — may be a Hide My Email relay address), `aud`/`iss`/`exp` (checked, not stored).
  The user's name is sent by the device ONLY on the first authorization and is stored as the display name.
  `authorization_code` → exchanged once for a refresh token (stored, only ever used to revoke on deletion). Nothing else.
"""
import os
import time
from typing import Optional

import httpx
import jwt
from jwt import PyJWKClient

APPLE_ISSUER = "https://appleid.apple.com"
APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys"
APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token"
APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke"
_jwks = PyJWKClient(APPLE_JWKS_URL, cache_keys=True, lifespan=6 * 3600)


def bundle_id() -> str:
    return os.environ.get("APPLE_BUNDLE_ID", "com.nomappsllc.nomnom").strip()


def verify_identity_token(identity_token: str) -> dict:
    """Validate signature (Apple JWKS), issuer, audience (our bundle id) and expiry. Returns the claims."""
    key = _jwks.get_signing_key_from_jwt(identity_token).key
    return jwt.decode(identity_token, key, algorithms=["RS256"], audience=bundle_id(), issuer=APPLE_ISSUER)


def _credentials() -> Optional[tuple[str, str, str]]:
    team, kid, pem = (os.environ.get(k, "").strip() for k in ("APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"))
    if not (team and kid and pem):
        return None
    pem = pem.replace("\\n", "\n").strip().strip('"')
    if "BEGIN" not in pem:
        # Bare base64 body pasted from the .p8 → re-wrap as PEM (64-char lines).
        body = "".join(pem.split())
        pem = "-----BEGIN PRIVATE KEY-----\n" + "\n".join(body[i:i + 64] for i in range(0, len(body), 64)) + "\n-----END PRIVATE KEY-----\n"
    return team, kid, pem


def revocation_configured() -> bool:
    return _credentials() is not None


def _client_secret() -> Optional[str]:
    creds = _credentials()
    if not creds:
        return None
    team, kid, pem = creds
    now = int(time.time())
    return jwt.encode({"iss": team, "iat": now, "exp": now + 300, "aud": APPLE_ISSUER, "sub": bundle_id()}, pem, algorithm="ES256", headers={"kid": kid})


async def exchange_code_for_refresh_token(authorization_code: str) -> Optional[str]:
    """Best-effort: without the Apple key configured we simply can't revoke later (deletion still proceeds)."""
    secret = _client_secret()
    if not secret or not authorization_code:
        return None
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.post(APPLE_TOKEN_URL, data={"client_id": bundle_id(), "client_secret": secret, "code": authorization_code, "grant_type": "authorization_code"})
        return r.json().get("refresh_token") if r.status_code == 200 else None
    except httpx.HTTPError:
        return None


async def revoke_refresh_token(refresh_token: str) -> bool:
    secret = _client_secret()
    if not secret or not refresh_token:
        return False
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.post(APPLE_REVOKE_URL, data={"client_id": bundle_id(), "client_secret": secret, "token": refresh_token, "token_type_hint": "refresh_token"})
        return r.status_code == 200
    except httpx.HTTPError:
        return False
