"""Premium must not vanish because RevenueCat was briefly unreachable; genuine verified loss must still remove it."""
import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import pytest

import subscriptions as subs


class _Result:
    def __init__(self, matched): self.matched_count = matched


class FakeUsers:
    """Minimal Mongo stand-in that honours the compare-and-set filter on entitlement_verified_at."""
    def __init__(self, doc):
        self.doc = doc
        self.updates = []

    async def find_one(self, q):
        return dict(self.doc)

    def _matches(self, q):
        if "$or" not in q:
            return True
        cur = self.doc.get("entitlement_verified_at")
        for cond in q["$or"]:
            c = cond["entitlement_verified_at"]
            if c == {"$exists": False} and "entitlement_verified_at" not in self.doc: return True
            if c is None and cur is None: return True
            if isinstance(c, dict) and "$lt" in c and cur is not None and cur < c["$lt"]: return True
        return False

    async def update_one(self, q, op):
        if not self._matches(q):
            return _Result(0)
        self.updates.append(op)
        self.doc.update(op.get("$set", {}))
        for k in op.get("$unset", {}):
            self.doc.pop(k, None)
        return _Result(1)


class FakeDB:
    def __init__(self, doc):
        self.users = FakeUsers(doc)


def verified_doc(minutes_ago, expires_in_days=20, plan="premium"):
    now = datetime.now(timezone.utc)
    at = now - timedelta(minutes=minutes_ago)
    return {"_id": "u1", "plan": plan, "entitlement_source": "revenuecat_server", "entitlement_verified_at": at,
            "entitlement_valid_until": at + timedelta(seconds=subs.CACHE_SECONDS),
            "entitlement_expires_at": now + timedelta(days=expires_in_days), "entitlement_sandbox": False}


class Failing:
    calls = 0

    def __init__(self, *a, **k): pass
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False
    async def get(self, *a, **k):
        Failing.calls += 1
        await asyncio.sleep(0.01)
        raise httpx.ConnectTimeout("boom")


def inactive_client(expired_days=1):
    class Inactive:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, *a, **k):
            exp = (datetime.now(timezone.utc) - timedelta(days=expired_days)).isoformat()
            class R:
                def raise_for_status(self): pass
                def json(self):
                    return {"subscriber": {"entitlements": {"pro": {"expires_date": exp, "product_identifier": "monthly", "purchase_date": exp}},
                                           "subscriptions": {"monthly": {"is_sandbox": False, "store": "app_store"}}}}
            return R()
    return Inactive


@pytest.fixture(autouse=True)
def env(monkeypatch):
    monkeypatch.setenv("REVENUECAT_SECRET_API_KEY", "test-key")
    monkeypatch.setattr(subs, "_locks", {})
    Failing.calls = 0


def test_outage_keeps_recently_verified_premium(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = verified_doc(minutes_ago=30)  # cache expired (5 min), inside 72h grace
    out = asyncio.run(subs.refresh_subscription(doc, FakeDB(doc)))
    assert out["plan"] == "premium" and out["entitlement_stale"] is True
    assert subs.verified_premium(out) is True  # AI gates still treat as Premium
    assert doc["plan"] == "premium"  # DB untouched except retry cooldown
    assert "entitlement_retry_after" in doc


def test_outage_after_grace_window_is_free(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = verified_doc(minutes_ago=4 * 24 * 60)
    out = asyncio.run(subs.refresh_subscription(doc, FakeDB(doc)))
    assert out["plan"] == "free"


def test_outage_never_extends_past_store_expiry(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = verified_doc(minutes_ago=30, expires_in_days=-1)  # store expiry RevenueCat last reported has passed
    out = asyncio.run(subs.refresh_subscription(doc, FakeDB(doc)))
    assert out["plan"] == "free"


def test_verified_inactive_removes_premium(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", inactive_client())
    doc = verified_doc(minutes_ago=30)
    out = asyncio.run(subs.refresh_subscription(doc, FakeDB(doc)))
    assert out["plan"] == "free" and doc["plan"] == "free" and "entitlement_stale" not in out


def test_strict_outage_raises_and_keeps_db(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = verified_doc(minutes_ago=30)
    with pytest.raises(subs.VerificationUnavailable):
        asyncio.run(subs.refresh_subscription(doc, FakeDB(doc), force=True, strict=True))
    assert doc["plan"] == "premium"


def test_concurrent_requests_coalesce_and_cooldown(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = verified_doc(minutes_ago=30)
    db = FakeDB(doc)

    async def burst():
        return await asyncio.gather(*[subs.refresh_subscription(dict(doc), db) for _ in range(8)])

    results = asyncio.run(burst())
    assert all(r["plan"] == "premium" for r in results)
    assert Failing.calls == 1  # lock + cooldown: one upstream call for the burst
    # Later request inside the cooldown doesn't call RevenueCat either.
    asyncio.run(subs.refresh_subscription(dict(db.users.doc), db))
    assert Failing.calls == 1


def test_client_supplied_premium_is_never_trusted(monkeypatch):
    monkeypatch.setattr(subs.httpx, "AsyncClient", Failing)
    doc = {"_id": "u2", "plan": "premium", "entitlement_source": "client"}  # legacy/spoofed
    out = asyncio.run(subs.refresh_subscription(doc, FakeDB(doc)))
    assert out["plan"] == "free" and subs.verified_premium(out) is False


# ---- request ordering: an older successful response must never replace a newer authoritative one -------------------------

def _ordered_clients(first_payload_premium: bool, second_payload_premium: bool):
    """Client whose 1st call (request A) is slow and returns `first`, 2nd call (request B) is fast and returns `second`."""
    order = {"n": 0}

    def payload(premium):
        now = datetime.now(timezone.utc)
        exp = (now + timedelta(days=20)) if premium else (now - timedelta(days=1))
        return {"subscriber": {"entitlements": {"pro": {"expires_date": exp.isoformat(), "product_identifier": "monthly", "purchase_date": exp.isoformat()}},
                               "subscriptions": {"monthly": {"is_sandbox": False, "store": "app_store"}}}}

    class Client:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, *a, **k):
            order["n"] += 1
            mine = order["n"]
            await asyncio.sleep(0.15 if mine == 1 else 0.01)  # A is slow, B is fast

            class R:
                def raise_for_status(self): pass
                def json(self): return payload(first_payload_premium if mine == 1 else second_payload_premium)
            return R()
    return Client


def _run_ordered(monkeypatch, first_premium, second_premium):
    monkeypatch.setattr(subs.httpx, "AsyncClient", _ordered_clients(first_premium, second_premium))
    doc = verified_doc(minutes_ago=30, plan="premium" if not second_premium else "free")
    doc.pop("entitlement_verified_at"); doc.pop("entitlement_valid_until")  # nothing cached → both requests go upstream
    db = FakeDB(doc)

    async def scenario():
        # Two independent backend instances → no shared lock: simulate by clearing the lock table between starts.
        a = asyncio.create_task(subs.refresh_subscription(dict(doc), db, force=True))
        await asyncio.sleep(0.02)
        subs._locks.clear()
        b = asyncio.create_task(subs.refresh_subscription(dict(doc), db, force=True))
        rb = await b
        ra = await a
        return ra, rb
    return asyncio.run(scenario()), db


def test_older_premium_response_cannot_overwrite_newer_inactive(monkeypatch):
    (ra, rb), db = _run_ordered(monkeypatch, first_premium=True, second_premium=False)
    assert rb["plan"] == "free"           # B: newer authoritative "inactive"
    assert db.users.doc["plan"] == "free"  # A's stale "premium" was rejected by the compare-and-set
    assert ra["plan"] == "free"           # A returns the newer stored state, not its stale payload


def test_older_inactive_response_cannot_overwrite_newer_premium(monkeypatch):
    (ra, rb), db = _run_ordered(monkeypatch, first_premium=False, second_premium=True)
    assert rb["plan"] == "premium"
    assert db.users.doc["plan"] == "premium"
    assert ra["plan"] == "premium"


def test_grace_never_outlives_store_expiry():
    now = datetime.now(timezone.utc)
    doc = verified_doc(minutes_ago=30, expires_in_days=0)
    doc["entitlement_expires_at"] = now + timedelta(hours=1)
    assert subs.grace_valid(doc, now) is True
    assert subs.grace_valid(doc, now + timedelta(hours=1)) is False        # exactly at expiry → no longer valid
    assert subs.grace_valid(doc, now + timedelta(hours=2)) is False        # well inside 72h, but past store expiry
    assert subs.grace_valid(doc, now + timedelta(hours=73)) is False       # past the grace window too
