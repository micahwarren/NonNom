"""RevenueCat webhook: server-side source of truth for premium, plus a stored history of every billing event.

Configure in RevenueCat → Project → Integrations → Webhooks:
  URL:                  https://<your-api-host>/api/webhooks/revenuecat
  Authorization header: Bearer <REVENUECAT_WEBHOOK_AUTH>
Optional REVENUECAT_SECRET_API_KEY (a v1 secret key) lets us re-read the subscriber from RevenueCat on each event instead
of trusting the event body alone. The RevenueCat app user ID is the NomNom user `_id`, so ObjectIds must never change.
"""
import hmac
import os
from datetime import datetime, timezone
from typing import Optional

import httpx
from bson import ObjectId
from fastapi import APIRouter, Header, HTTPException, Request

from core import db, now_utc, logger

ENTITLEMENT = os.environ.get("REVENUECAT_ENTITLEMENT", "pro")
WEBHOOK_AUTH = os.environ.get("REVENUECAT_WEBHOOK_AUTH", "")
RC_SECRET = os.environ.get("REVENUECAT_SECRET_API_KEY", "")

ACTIVE_EVENTS = {"INITIAL_PURCHASE", "RENEWAL", "UNCANCELLATION", "PRODUCT_CHANGE", "NON_RENEWING_PURCHASE",
                 "TEMPORARY_ENTITLEMENT_GRANT", "SUBSCRIPTION_EXTENDED"}
# CANCELLATION / BILLING_ISSUE keep access until EXPIRATION, so they don't change the plan on their own.
ENDED_EVENTS = {"EXPIRATION"}

router = APIRouter()


def _user_oid(*ids: Optional[str]) -> Optional[ObjectId]:
    for i in ids:
        if i and ObjectId.is_valid(i):
            return ObjectId(i)
    return None


async def _premium_from_revenuecat(app_user_id: str) -> Optional[bool]:
    if not RC_SECRET:
        return None
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.get(f"https://api.revenuecat.com/v1/subscribers/{app_user_id}", headers={"Authorization": f"Bearer {RC_SECRET}"})
        r.raise_for_status()
        ent = (r.json().get("subscriber", {}).get("entitlements") or {}).get(ENTITLEMENT)
        if not ent:
            return False
        exp = ent.get("expires_date")
        return exp is None or datetime.fromisoformat(exp.replace("Z", "+00:00")) > datetime.now(timezone.utc)
    except Exception as e:  # noqa: BLE001 — fall back to the event body
        logger.warning("RevenueCat subscriber lookup failed: %s", e)
        return None


async def _set_plan(uid: ObjectId, premium: bool, event_type: str):
    await db().users.update_one({"_id": uid}, {"$set": {
        "plan": "premium" if premium else "free", "entitlement_source": "revenuecat_webhook",
        "entitlement_synced_at": now_utc(), "last_billing_event": event_type}})


@router.post("/webhooks/revenuecat")
async def revenuecat_webhook(request: Request, authorization: Optional[str] = Header(default=None)):
    if not WEBHOOK_AUTH:
        raise HTTPException(503, "Webhook not configured")
    if not authorization or not hmac.compare_digest(authorization.removeprefix("Bearer ").strip(), WEBHOOK_AUTH):
        raise HTTPException(401, "Unauthorized")
    body = await request.json()
    ev = body.get("event") or {}
    etype = ev.get("type", "UNKNOWN")
    event_id = ev.get("id")
    if event_id:
        if await db().billing_events.find_one({"event_id": event_id}, {"_id": 1}):
            return {"ok": True, "duplicate": True}
    uid = _user_oid(ev.get("app_user_id"), ev.get("original_app_user_id"), *(ev.get("aliases") or []))
    await db().billing_events.insert_one({
        "event_id": event_id, "type": etype, "user_id": uid, "app_user_id": ev.get("app_user_id"),
        "product_id": ev.get("product_id"), "entitlement_ids": ev.get("entitlement_ids"), "store": ev.get("store"),
        "environment": ev.get("environment"), "price": ev.get("price"), "currency": ev.get("currency"),
        "purchased_at_ms": ev.get("purchased_at_ms"), "expiration_at_ms": ev.get("expiration_at_ms"),
        "received_at": now_utc(), "raw": ev})

    if etype == "TRANSFER":
        for frm in ev.get("transferred_from") or []:
            if (o := _user_oid(frm)):
                await _set_plan(o, bool(await _premium_from_revenuecat(frm)), etype)
        for to in ev.get("transferred_to") or []:
            if (o := _user_oid(to)):
                live = await _premium_from_revenuecat(to)
                await _set_plan(o, True if live is None else live, etype)
        return {"ok": True}

    if not uid:
        return {"ok": True, "skipped": "no NomNom user id on event"}
    if etype not in ACTIVE_EVENTS | ENDED_EVENTS and etype != "TEST":
        return {"ok": True}
    if etype == "TEST":
        return {"ok": True, "test": True}
    live = await _premium_from_revenuecat(str(uid))
    if live is None:
        ents = ev.get("entitlement_ids") or ([ev["entitlement_id"]] if ev.get("entitlement_id") else [])
        if ents and ENTITLEMENT not in ents:
            return {"ok": True, "skipped": "other entitlement"}
        live = etype in ACTIVE_EVENTS
    await _set_plan(uid, live, etype)
    return {"ok": True, "premium": live}
