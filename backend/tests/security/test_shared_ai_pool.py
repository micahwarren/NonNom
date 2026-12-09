"""Shared free AI allowance: photo scan + Describe Meal draw from ONE pool of 3/day, enforced server-side, concurrency-safe,
errors/refunds don't consume, premium unlimited, resets with the existing local-day boundary. Backward compatible: legacy
`ai_usage` records keep their per-type `type`; counting uses the pool's type set."""
import asyncio
from datetime import timedelta

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import core

pytestmark = pytest.mark.asyncio
FREE = {"_id": "free-user", "plan": "free"}
PREMIUM = {"_id": "prem-user", "plan": "premium", "premium_source": "revenuecat"}


@pytest.fixture
def mdb(monkeypatch):
    database = AsyncMongoMockClient(tz_aware=True).shared_pool
    monkeypatch.setattr(core, "db", lambda: database)
    monkeypatch.setattr(core, "is_premium", lambda u: u.get("plan") == "premium")
    return database


async def use(user, kind, status="ok"):
    await core.ai_gate(user, kind, 0)
    return await core.ai_record(user, kind, status)


async def remaining(user):
    u = await core.ai_usage_today(user, 0)
    return u["ai_log"]["limit"] - u["ai_log"]["used"] if u["ai_log"]["limit"] is not None else None


@pytest.mark.parametrize("combo", [
    ["meal_photo_scan"] * 3, ["natural_language_parse"] * 3,
    ["meal_photo_scan", "meal_photo_scan", "natural_language_parse"], ["meal_photo_scan", "natural_language_parse", "natural_language_parse"],
    ["natural_language_parse", "meal_photo_scan", "natural_language_parse"],
])
async def test_any_combination_of_three_exhausts_the_shared_pool(mdb, combo):
    assert await remaining(FREE) == 3
    for i, kind in enumerate(combo):
        await use(FREE, kind)
        assert await remaining(FREE) == 2 - i
    for kind in ("meal_photo_scan", "natural_language_parse"):  # switching modes does not help
        with pytest.raises(HTTPException) as e:
            await core.ai_gate(FREE, kind, 0)
        assert e.value.status_code == 402 and "3 free AI logs" in e.value.detail
    u = await core.ai_usage_today(FREE, 0)
    assert u["meal_photo_scan"] == u["natural_language_parse"] == u["ai_log"] == {"used": 3, "limit": 3}
    assert await mdb.ai_usage.count_documents({"status": "reserved"}) == 0  # failed gates leave no reservation behind


async def test_simultaneous_final_use_only_one_wins(mdb):
    await use(FREE, "meal_photo_scan"); await use(FREE, "natural_language_parse")
    assert await remaining(FREE) == 1
    results = await asyncio.gather(*[core.ai_gate(FREE, k, 0) for k in ("meal_photo_scan", "natural_language_parse", "meal_photo_scan", "natural_language_parse")], return_exceptions=True)
    winners = [r for r in results if isinstance(r, str)]
    losers = [r for r in results if isinstance(r, HTTPException)]
    assert len(winners) == 1 and len(losers) == 3 and all(l.status_code == 402 for l in losers)
    assert await mdb.ai_usage.count_documents({"status": "reserved"}) == 1  # exactly the winner's in-flight reservation
    # the winner finishing turns its reservation into the consumed record; no extra document is created
    await core.ai_record(FREE, "meal_photo_scan", "ok", {"items": 2})
    assert await mdb.ai_usage.count_documents({"user_id": "free-user"}) == 3
    assert await remaining(FREE) == 0


async def test_errors_and_refunds_do_not_consume_and_stale_reservations_expire(mdb):
    await use(FREE, "natural_language_parse", status="error")
    assert await remaining(FREE) == 3
    scan_id = await use(FREE, "meal_photo_scan")
    assert await remaining(FREE) == 2
    from bson import ObjectId
    await mdb.ai_usage.update_one({"_id": ObjectId(scan_id)}, {"$set": {"status": "refunded"}})  # same semantics discard_photo_scan uses
    assert await remaining(FREE) == 3
    # a request that died between gate and record stops counting after the reservation TTL
    stale = await core.ai_gate(FREE, "meal_photo_scan", 0)
    await mdb.ai_usage.update_one({"_id": ObjectId(stale)}, {"$set": {"created_at": core.now_utc() - core.RESERVATION_TTL - timedelta(seconds=1)}})
    for _ in range(3):
        await use(FREE, "natural_language_parse")
    with pytest.raises(HTTPException):
        await core.ai_gate(FREE, "meal_photo_scan", 0)


async def test_daily_reset_uses_existing_local_day_boundary(mdb):
    for _ in range(3):
        await use(FREE, "meal_photo_scan")
    assert await remaining(FREE) == 0
    await mdb.ai_usage.update_many({"user_id": "free-user"}, {"$set": {"created_at": core.now_utc() - timedelta(days=1, hours=1)}})  # "yesterday" in local time
    assert await remaining(FREE) == 3
    await use(FREE, "natural_language_parse")
    assert await remaining(FREE) == 2


async def test_legacy_records_without_pool_still_count(mdb):
    await mdb.ai_usage.insert_many([{"user_id": "free-user", "type": "meal_photo_scan", "status": "ok", "created_at": core.now_utc(), "meta": {}},
                                     {"user_id": "free-user", "type": "natural_language_parse", "status": "ok", "created_at": core.now_utc(), "meta": {}}])
    assert await remaining(FREE) == 1


async def test_premium_unlimited_and_other_pools_unchanged(mdb):
    for _ in range(10):
        await use(PREMIUM, "meal_photo_scan"); await use(PREMIUM, "natural_language_parse")
    u = await core.ai_usage_today(PREMIUM, 0)
    assert u["ai_log"] == {"used": 20, "limit": None}
    assert await remaining(PREMIUM) is None
    # meal_recommendation / exercise_parse keep their own independent limits
    for _ in range(core.FREE_AI_LIMITS["meal_recommendation"]):
        await use(FREE, "meal_recommendation")
    with pytest.raises(HTTPException):
        await core.ai_gate(FREE, "meal_recommendation", 0)
    assert await remaining(FREE) == 3
    assert core.FREE_AI_LIMITS["ai_log"] == 3 and "meal_photo_scan" not in core.FREE_AI_LIMITS
