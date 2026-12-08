"""Push notifications + server-side reminder scheduler.

Two providers, chosen with PUSH_PROVIDER:
- "emergent" (default while hosted on Emergent): the Emergent/SuprSend relay. It keeps device tokens on its side.
- "expo": Expo Push Service. We store each device's Expo push token in `push_tokens` and send to it ourselves.
Device tokens are always recorded in `push_tokens` so the switch needs no extra step from users beyond opening an updated
app. Every send is wrapped so a push failure never blocks the primary operation.
"""
import asyncio
import os
from datetime import timedelta
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from core import db, current_user, tz_dep, now_utc, local_today, local_now, day_bounds, logger
from nutrition import user_targets, nom_name_of

PUSH_PROVIDER = os.environ.get("PUSH_PROVIDER", "emergent").lower()
PUSH_BASE_URL = "https://integrations.emergentagent.com"
PUSH_KEY = os.environ.get("EMERGENT_PUSH_KEY", "placeholder")
EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_ACCESS_TOKEN = os.environ.get("EXPO_ACCESS_TOKEN", "")  # optional: only if "enhanced push security" is on in Expo
_client = httpx.AsyncClient(base_url=PUSH_BASE_URL, headers={"X-Push-Key": PUSH_KEY}, timeout=10.0)
_expo = httpx.AsyncClient(timeout=15.0, headers={"Accept": "application/json", **({"Authorization": f"Bearer {EXPO_ACCESS_TOKEN}"} if EXPO_ACCESS_TOKEN else {})})

router = APIRouter()


class RegisterPushBody(BaseModel):
    user_id: str
    platform: str  # "android" | "ios"
    device_token: str  # native APNs/FCM token (older builds) or ExponentPushToken[...] (newer builds)
    expo_push_token: Optional[str] = None


def _is_expo_token(t: Optional[str]) -> bool:
    return bool(t) and (t.startswith("ExponentPushToken[") or t.startswith("ExpoPushToken["))


@router.post("/register-push", status_code=201)
async def register_push(body: RegisterPushBody, user=Depends(current_user), tz: int = Depends(tz_dep)):
    if body.user_id != str(user["_id"]):
        raise HTTPException(403, "Token must be registered for the signed-in account")
    expo_token = body.expo_push_token or (body.device_token if _is_expo_token(body.device_token) else None)
    now = now_utc()
    await db().push_tokens.update_one(
        {"expo_token": expo_token} if expo_token else {"native_token": body.device_token},
        {"$set": {"user_id": user["_id"], "platform": body.platform, "expo_token": expo_token,
                  "native_token": None if _is_expo_token(body.device_token) else body.device_token, "updated_at": now},
         "$setOnInsert": {"created_at": now}}, upsert=True)
    if PUSH_PROVIDER == "expo":
        if not expo_token:
            raise HTTPException(409, "This app version can't receive notifications from the new server. Please update NomNom.")
    else:
        resp = await _client.post("/api/v1/push/users/register", json={"user_id": body.user_id, "platform": body.platform, "device_token": body.device_token})
        if resp.status_code == 401:
            raise HTTPException(500, "EMERGENT_PUSH_KEY missing or invalid")
        if resp.status_code >= 500:
            raise HTTPException(502, "Push provider unavailable")
        resp.raise_for_status()
    # Remember that this account can receive push + its local timezone so server reminders fire at the right local time.
    await db().users.update_one({"_id": user["_id"]}, {"$set": {"push_registered_at": now, "push_platform": body.platform, "tz_offset": tz}})
    return {"status": "registered"}


async def _send_expo(recipients: list[str], data: dict) -> None:
    from bson import ObjectId
    ids = [ObjectId(r) for r in recipients]
    tokens = await db().push_tokens.find({"user_id": {"$in": ids}, "expo_token": {"$ne": None}}, {"expo_token": 1}).to_list(None)
    messages = [{"to": t["expo_token"], "title": data["title"], "body": data["message"], "sound": "default",
                 "data": {"action_url": data.get("action_url")} if data.get("action_url") else {}} for t in tokens]
    for i in range(0, len(messages), 100):
        chunk = messages[i:i + 100]
        resp = await _expo.post(EXPO_PUSH_URL, json=chunk)
        if resp.status_code >= 500:
            raise HTTPException(502, "Push provider unavailable")
        resp.raise_for_status()
        for msg, ticket in zip(chunk, resp.json().get("data", [])):
            if ticket.get("status") == "error" and (ticket.get("details") or {}).get("error") == "DeviceNotRegistered":
                await db().push_tokens.delete_one({"expo_token": msg["to"]})


async def send_push(recipients: list[str], data: dict, idempotency_key: Optional[str] = None) -> None:
    if not recipients:
        return
    if len(recipients) > 100:
        raise ValueError("max 100 recipients per /trigger call; chunk before sending")
    if "title" not in data or "message" not in data:
        raise ValueError("data must include title and message")
    if PUSH_PROVIDER == "expo":
        # Duplicate protection for scheduled pushes is handled by push_log (_once); idempotency keys are relay-only.
        await _send_expo(recipients, data)
        return
    payload: dict = {"recipients": recipients, "data": data}
    if idempotency_key:
        payload["$idempotency_key"] = idempotency_key
    resp = await _client.post("/api/v1/push/trigger", json=payload)
    if resp.status_code == 401:
        raise HTTPException(500, "EMERGENT_PUSH_KEY missing or invalid")
    if resp.status_code >= 500:
        raise HTTPException(502, "Push provider unavailable")
    resp.raise_for_status()


async def notify(user_doc: dict, pref: str, title: str, message: str, action_url: Optional[str] = None, key: Optional[str] = None) -> bool:
    """Send to one user if they registered for push and the matching Notifications toggle is on. Never raises."""
    if not user_doc or not user_doc.get("push_registered_at"):
        return False
    prefs = user_doc.get("notifications") or {}
    if pref and not prefs.get(pref, True):
        return False
    data = {"title": title, "message": message}
    if action_url:
        data["action_url"] = action_url
    try:
        await send_push([str(user_doc["_id"])], data, idempotency_key=key)
        return True
    except Exception as e:  # noqa: BLE001 — push is best-effort
        logger.warning("Push failed (non-blocking): %s", e)
        return False


async def notify_user_id(user_id, pref: str, title: str, message: str, action_url: Optional[str] = None, key: Optional[str] = None):
    doc = await db().users.find_one({"_id": user_id}, {"notifications": 1, "push_registered_at": 1, "nom_name": 1})
    return await notify(doc, pref, title, message, action_url, key)


# --- scheduled reminders (meal / streak / low macros), local-time aware ------------------------------------------------
MEAL_WINDOWS = {"breakfast": (8, 0), "lunch": (12, 30), "dinner": (18, 30)}
STREAK_WINDOW = (20, 30)
TICK_SECONDS = 300


async def _once(user, kind: str, day: str) -> bool:
    """Dedupe: returns True the first time a (user, kind, day) push is attempted."""
    try:
        await db().push_log.insert_one({"user_id": user["_id"], "kind": kind, "day": day, "created_at": now_utc()})
        return True
    except Exception:
        return False


async def _remaining(user, tz: int) -> dict:
    start, end = day_bounds(local_today(tz), tz)
    foods = await db().food_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}, {"calories": 1, "protein_g": 1, "meal": 1}).to_list(None)
    t = user_targets(user)
    return {"entries": len(foods), "meals": {f.get("meal") for f in foods},
            "cal_left": t["calories"] - sum(f.get("calories", 0) for f in foods), "protein_left": t["protein_g"] - sum(f.get("protein_g", 0) for f in foods)}


async def reminder_tick():
    cursor = db().users.find({"push_registered_at": {"$ne": None}}, {"notifications": 1, "push_registered_at": 1, "nom_name": 1, "tz_offset": 1, "targets": 1, "last_logged_day": 1, "streak_days": 1})
    async for user in cursor:
        tz = int(user.get("tz_offset") or 0)
        now = local_now(tz)
        day = local_today(tz).isoformat()
        prefs = user.get("notifications") or {}
        name = nom_name_of(user)
        in_window = lambda h, m: (now.hour, now.minute) >= (h, m) and (now.hour * 60 + now.minute) < (h * 60 + m + 20)  # noqa: E731
        for meal, (h, m) in MEAL_WINDOWS.items():
            if prefs.get(meal) and in_window(h, m):
                r = await _remaining(user, tz)
                if meal not in r["meals"] and await _once(user, f"meal_{meal}", day):
                    low = f" You still have {int(r['protein_left'])}g of protein to go." if r["protein_left"] > 25 and r["entries"] else ""
                    await notify(user, meal, f"{name} says: time for {meal}", f"Log your {meal} when you're ready.{low}", "/(tabs)/log", f"{user['_id']}:{meal}:{day}")
        if prefs.get("streak", True) and in_window(*STREAK_WINDOW) and user.get("last_logged_day") != day and await _once(user, "streak", day):
            streak = int(user.get("streak_days") or 0)
            body = f"Log one thing to keep your {streak}-day streak alive." if streak else "Log one thing today and start a streak."
            await notify(user, "streak", f"{name} is waiting", body, "/(tabs)", f"{user['_id']}:streak:{day}")


async def reminder_loop():
    while True:
        try:
            await reminder_tick()
        except Exception as e:  # noqa: BLE001
            logger.warning("reminder tick failed: %s", e)
        await asyncio.sleep(TICK_SECONDS)


def start_scheduler() -> asyncio.Task:
    return asyncio.create_task(reminder_loop())


async def ensure_indexes():
    await db().push_log.create_index([("user_id", 1), ("kind", 1), ("day", 1)], unique=True)
    await db().push_log.create_index("created_at", expireAfterSeconds=60 * 60 * 24 * 14)
    await db().push_tokens.create_index("user_id")
    await db().push_tokens.create_index("expo_token", unique=True, partialFilterExpression={"expo_token": {"$type": "string"}})
