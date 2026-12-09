"""Server-owned RevenueCat verification. Client flags never grant access."""
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

import httpx

CACHE_SECONDS = 300
# Bounded grace: when RevenueCat can't be reached, a subscriber whose Premium was *securely verified by our server* within this
# window keeps access. It never extends past the store expiry RevenueCat last reported, and a successful verification that says
# "inactive" ends it immediately. Stale data can therefore never become permanent Premium.
GRACE_SECONDS = int(os.getenv("REVENUECAT_GRACE_SECONDS", str(72 * 3600)))
# After a failed lookup, don't hammer RevenueCat from every request; reuse cached/grace state until this cooldown passes.
RETRY_COOLDOWN_SECONDS = 60

_locks: dict = {}


class VerificationUnavailable(Exception):
    pass


def utc(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if not isinstance(value, datetime):
        raise ValueError("Invalid subscription date")
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def cache_valid(user, now=None):
    now = now or datetime.now(timezone.utc)
    try:
        return (user.get("entitlement_source") == "revenuecat_server"
                and utc(user["entitlement_verified_at"]) <= now
                and utc(user["entitlement_valid_until"]) > now
                and utc(user["entitlement_verified_at"]) + timedelta(seconds=CACHE_SECONDS) > now
                and (not user.get("entitlement_sandbox") or allow_sandbox()))
    except (KeyError, ValueError, TypeError):
        return False


def grace_valid(user, now=None):
    """Last server-verified Premium is recent (< GRACE_SECONDS) and the store expiry RevenueCat reported hasn't passed."""
    now = now or datetime.now(timezone.utc)
    try:
        if user.get("entitlement_source") != "revenuecat_server" or user.get("plan") != "premium":
            return False
        verified_at = utc(user["entitlement_verified_at"])
        if not (verified_at <= now < verified_at + timedelta(seconds=GRACE_SECONDS)):
            return False
        expires = user.get("entitlement_expires_at")
        if expires is not None and utc(expires) <= now:
            return False
        return not user.get("entitlement_sandbox") or allow_sandbox()
    except (KeyError, ValueError, TypeError):
        return False


def verified_premium(user):
    return user.get("plan") == "premium" and (cache_valid(user) or (user.get("entitlement_stale") is True and grace_valid(user)))


def allow_sandbox():
    return os.getenv("REVENUECAT_ALLOW_SANDBOX", "false").lower() == "true"


def parse_entitlement(payload, now, sandbox_allowed=False):
    """Return access, its expiry, and whether the verified purchase is sandbox."""
    subscriber = payload["subscriber"]
    entitlements = subscriber["entitlements"]
    if not isinstance(entitlements, dict):
        raise ValueError("Invalid entitlement response")
    ent = entitlements.get(os.getenv("REVENUECAT_ENTITLEMENT_ID", "pro"))
    if ent is None:
        return False, None, False
    # A missing expiry is malformed; an explicit null is a lifetime entitlement.
    expiry = utc(ent["expires_date"]) if ent["expires_date"] is not None else None
    grace = utc(ent["grace_period_expires_date"]) if ent.get("grace_period_expires_date") else None
    if expiry and grace:
        expiry = max(expiry, grace)
    product = ent["product_identifier"]
    purchase = subscriber.get("subscriptions", {}).get(product)
    if purchase is None:
        purchases = subscriber.get("non_subscriptions", {}).get(product, [])
        purchase = next((p for p in reversed(purchases) if p.get("purchase_date") == ent.get("purchase_date")), None)
    # Require the matching transaction to establish sandbox/refund status.
    if not isinstance(purchase, dict) or not isinstance(purchase.get("is_sandbox"), bool):
        raise ValueError("Missing verified purchase details")
    sandbox = purchase["is_sandbox"] or purchase.get("store") == "test_store"
    active = (expiry is None or expiry > now) and not purchase.get("refunded_at")
    return bool(active and (sandbox_allowed or not sandbox)), expiry, sandbox


def _lock_for(user_id):
    key = str(user_id)
    lock = _locks.get(key)
    if lock is None:
        import asyncio
        lock = _locks[key] = asyncio.Lock()
    return lock


def _unverified(user, now):
    """RevenueCat unreachable: keep securely verified state within the bounded grace, otherwise free. Never touches the DB."""
    if cache_valid(user, now):
        return user
    if grace_valid(user, now):
        return {**user, "entitlement_stale": True}
    return {**user, "plan": "free"}


async def refresh_subscription(user, database, *, force=False, strict=False):
    now = datetime.now(timezone.utc)
    if not force and cache_valid(user, now):
        return user
    # Respect the post-failure cooldown so concurrent requests don't all hit RevenueCat (and don't each flip state).
    # Strict callers (/me/entitlement) always attempt a real verification so they can report 503 honestly.
    try:
        if not force and not strict and user.get("entitlement_retry_after") and utc(user["entitlement_retry_after"]) > now:
            return _unverified(user, now)
    except (ValueError, TypeError):
        pass
    async with _lock_for(user["_id"]):
        fresh = await database.users.find_one({"_id": user["_id"]})
        if fresh:
            user = {**user, **{k: v for k, v in fresh.items() if k.startswith("entitlement_") or k == "plan"}}
        now = datetime.now(timezone.utc)
        if not force and cache_valid(user, now):
            return user  # another request verified while we waited
        try:
            if not force and not strict and user.get("entitlement_retry_after") and utc(user["entitlement_retry_after"]) > now:
                return _unverified(user, now)  # another request just failed; honour its cooldown
        except (ValueError, TypeError):
            pass
        key = os.getenv("REVENUECAT_SECRET_API_KEY", "").strip()
        try:
            if not key:
                raise VerificationUnavailable("RevenueCat server key is not configured")
            async with httpx.AsyncClient(timeout=10) as client:
                response = await client.get(
                    "https://api.revenuecat.com/v1/subscribers/" + quote(str(user["_id"]), safe=""),
                    headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
                )
            response.raise_for_status()
            premium, expiry, sandbox = parse_entitlement(response.json(), now, allow_sandbox())
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, VerificationUnavailable) as exc:
            await database.users.update_one({"_id": user["_id"]}, {"$set": {"entitlement_retry_after": now + timedelta(seconds=RETRY_COOLDOWN_SECONDS)}})
            if strict:
                raise VerificationUnavailable("Subscription verification is temporarily unavailable") from exc
            # "Couldn't verify right now" is not "RevenueCat says inactive": keep bounded grace, never honor client grants.
            return _unverified(user, now)
        valid_until = now + timedelta(seconds=CACHE_SECONDS)
        if premium and expiry:
            valid_until = min(valid_until, expiry)
        fields = {"plan": "premium" if premium else "free", "entitlement_source": "revenuecat_server",
                  "entitlement_verified_at": now, "entitlement_valid_until": valid_until,
                  "entitlement_expires_at": expiry, "entitlement_sandbox": sandbox}
        # Atomic compare-and-set on the verification start time: a slower, *older* request (this process or another backend
        # instance) can never overwrite a newer authoritative result — in either direction (premium→free or free→premium).
        result = await database.users.update_one(
            {"_id": user["_id"], "$or": [{"entitlement_verified_at": {"$exists": False}}, {"entitlement_verified_at": None},
                                         {"entitlement_verified_at": {"$lt": now}}]},
            {"$set": fields, "$unset": {"entitlement_retry_after": ""}})
        if result.matched_count == 0:
            newer = await database.users.find_one({"_id": user["_id"]})
            if newer:
                merged = {**user, **{k: v for k, v in newer.items() if k.startswith("entitlement_") or k == "plan"}}
                merged.pop("entitlement_stale", None)
                return merged
        user.pop("entitlement_stale", None)
        return {**user, **fields}


# --- Account deletion: erase the matching RevenueCat customer (App User ID == Mongo account _id) --------------------------
import asyncio
import logging

_log = logging.getLogger("nomnom")
DELETION_MAX_ATTEMPTS = 12
RC_DELETE_URL = "https://api.revenuecat.com/v1/subscribers/"


async def delete_revenuecat_customer(app_user_id: str) -> tuple[bool, str]:
    """DELETE the RevenueCat customer. 200 and 404 (already gone / never existed) are both treated as deleted.
    Returns (ok, detail). `detail` never contains credentials or personal data — only an HTTP status / error class."""
    key = os.getenv("REVENUECAT_SECRET_API_KEY", "").strip()
    if not key:
        return False, "revenuecat_key_missing"
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.delete(RC_DELETE_URL + quote(app_user_id, safe=""),
                                    headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
    except httpx.HTTPError as exc:
        return False, f"network:{type(exc).__name__}"
    if r.status_code in (200, 404):
        return True, f"http_{r.status_code}"
    return False, f"http_{r.status_code}"


def _backoff(attempts: int) -> timedelta:
    return timedelta(minutes=min(5 * (2 ** max(attempts - 1, 0)), 24 * 60))


async def erase_revenuecat_customer(database, app_user_id: str) -> str:
    """Called from DELETE /me after NomNom data is gone. On failure, queue a retry row (id + sanitized error only)
    so the erasure is eventually completed by `retry_pending_deletions`. Returns "deleted" | "pending"."""
    ok, detail = await delete_revenuecat_customer(app_user_id)
    if ok:
        await database.deletion_retry.delete_many({"provider": "revenuecat", "app_user_id": app_user_id})
        return "deleted"
    now = datetime.now(timezone.utc)
    await database.deletion_retry.update_one(
        {"provider": "revenuecat", "app_user_id": app_user_id},
        {"$set": {"last_error": detail, "last_attempt_at": now, "next_attempt_at": now + _backoff(1)},
         "$inc": {"attempts": 1}, "$setOnInsert": {"created_at": now}},
        upsert=True)
    _log.warning("revenuecat customer deletion deferred app_user_id=%s reason=%s", app_user_id, detail)
    return "pending"


async def retry_pending_deletions(database, limit: int = 20) -> int:
    """Scheduler sweep: re-attempt queued RevenueCat deletions whose backoff has elapsed. Returns how many completed."""
    now = datetime.now(timezone.utc)
    done = 0
    cursor = database.deletion_retry.find({"provider": "revenuecat", "next_attempt_at": {"$lte": now},
                                           "attempts": {"$lt": DELETION_MAX_ATTEMPTS}}).limit(limit)
    async for row in cursor:
        ok, detail = await delete_revenuecat_customer(row["app_user_id"])
        if ok:
            await database.deletion_retry.delete_one({"_id": row["_id"]})
            _log.info("revenuecat customer deletion completed app_user_id=%s", row["app_user_id"])
            done += 1
            continue
        attempts = int(row.get("attempts", 0)) + 1
        await database.deletion_retry.update_one({"_id": row["_id"]}, {"$set": {
            "attempts": attempts, "last_error": detail, "last_attempt_at": now, "next_attempt_at": now + _backoff(attempts)}})
        if attempts >= DELETION_MAX_ATTEMPTS:
            _log.error("revenuecat customer deletion gave up app_user_id=%s reason=%s (manual action needed)", row["app_user_id"], detail)
        await asyncio.sleep(0)
    return done
