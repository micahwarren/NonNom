"""Shared config, DB handle, auth dependencies, AI + storage helpers."""
import asyncio
import json
import logging
import os
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

import jwt
import requests
from bson import ObjectId
from pydantic import BaseModel, ConfigDict
from dotenv import load_dotenv
from fastapi import Depends, Header, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import InvalidTokenError
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase
from pwdlib import PasswordHash

from emergentintegrations.llm.chat import LlmChat, UserMessage, ImageContent, TextDelta, StreamDone

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]
JWT_SECRET = os.environ["JWT_SECRET_KEY"]
EMERGENT_LLM_KEY = os.environ["EMERGENT_LLM_KEY"]
APP_NAME = os.environ.get("APP_NAME", "nomnom")
APP_PUBLIC_URL = (os.environ.get("APP_PUBLIC_URL") or "").rstrip("/")
USDA_API_KEY = (os.environ.get("USDA_API_KEY") or "").strip() or "DEMO_KEY"  # DEMO_KEY = official USDA public key, 30 req/hr
JWT_ALGO = "HS256"
TOKEN_DAYS = 30

# Configurable free-tier daily AI limits (override with FREE_AI_LIMITS='{"ai_log":3,...}').
# Photo scan + Describe Meal draw from ONE shared daily pool ("AI logs"); legacy per-type keys in an override still map here.
AI_POOLS = {"meal_photo_scan": "ai_log", "natural_language_parse": "ai_log"}
_default_limits = {"ai_log": 3, "meal_recommendation": 2, "exercise_parse": 3}
try:
    _override = json.loads(os.environ.get("FREE_AI_LIMITS", "{}"))
    FREE_AI_LIMITS = {**_default_limits, **{AI_POOLS.get(k, k): v for k, v in _override.items()}}
except json.JSONDecodeError:
    FREE_AI_LIMITS = _default_limits
RESERVATION_TTL = timedelta(minutes=2)  # an in-flight reservation that never completed stops counting after this

STORAGE_BASE = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
STORAGE_URL = STORAGE_BASE.rstrip("/") + "/objstore/api/v1/storage"

password_hash = PasswordHash.recommended()
bearer = HTTPBearer(auto_error=False)
logger = logging.getLogger("nomnom")
logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")

MEALS = ("breakfast", "lunch", "dinner", "snacks")


class _DB:
    client: Optional[AsyncIOMotorClient] = None
    db: Optional[AsyncIOMotorDatabase] = None


_state = _DB()


def connect_db():
    _state.client = AsyncIOMotorClient(MONGO_URL)
    _state.db = _state.client[DB_NAME]
    return _state.db


def close_db():
    if _state.client:
        _state.client.close()


def db() -> AsyncIOMotorDatabase:
    return _state.db


# --- time helpers --------------------------------------------------------------
def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def local_today(tz_offset_min: int) -> date:
    """Client sends JS getTimezoneOffset() (minutes, positive west of UTC)."""
    return (now_utc() - timedelta(minutes=tz_offset_min)).date()


def local_now(tz_offset_min: int) -> datetime:
    return now_utc() - timedelta(minutes=tz_offset_min)


def day_bounds(day: date, tz_offset_min: int) -> tuple[datetime, datetime]:
    start = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc) + timedelta(minutes=tz_offset_min)
    return start, start + timedelta(days=1)


def to_local_day(dt: datetime, tz_offset_min: int) -> date:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return (dt - timedelta(minutes=tz_offset_min)).date()


def infer_meal(tz_offset_min: int) -> str:
    h = local_now(tz_offset_min).hour + local_now(tz_offset_min).minute / 60
    if h < 10.5:
        return "breakfast"
    if h < 14.5:
        return "lunch"
    if h < 20:
        return "dinner"
    return "snacks"


def tz_dep(x_tz_offset: Optional[str] = Header(default=None)) -> int:
    try:
        v = int(x_tz_offset) if x_tz_offset is not None else 0
    except ValueError:
        v = 0
    return max(-840, min(840, v))


# --- auth ----------------------------------------------------------------------
def issue_token(user_id: str, auth_version: int = 0) -> str:
    now = now_utc()
    return jwt.encode({"sub": user_id, "av": auth_version, "iat": now, "exp": now + timedelta(days=TOKEN_DAYS)}, JWT_SECRET, algorithm=JWT_ALGO)


def demo_account_disabled(user: dict) -> bool:
    return (user.get("email") == "demo@nomnom.app" or user.get("is_demo_account") is True) and os.getenv("ENABLE_DEMO_ACCOUNT", "false").lower() != "true"


async def current_user(creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    unauth = HTTPException(status_code=401, detail="Invalid or expired token", headers={"WWW-Authenticate": "Bearer"})
    if not creds or creds.scheme.lower() != "bearer":
        raise unauth
    try:
        payload = jwt.decode(creds.credentials, JWT_SECRET, algorithms=[JWT_ALGO])
        user = await db().users.find_one({"_id": ObjectId(payload["sub"])})
    except (InvalidTokenError, TypeError, ValueError, KeyError):
        raise unauth
    if not user or demo_account_disabled(user) or payload.get("av", 0) != user.get("auth_version", 0):
        raise unauth
    from subscriptions import refresh_subscription
    return await refresh_subscription(user, db())


class ApiModel(BaseModel):
    """Base for every request body: NaN/Infinity are rejected at validation (they would otherwise reach Mongo and break JSON
    responses with a 500) and unknown fields are ignored (ownership always comes from the token, never the body)."""
    model_config = ConfigDict(allow_inf_nan=False, extra="ignore")


def oid(value: str, what: str = "id") -> ObjectId:
    try:
        return ObjectId(value)
    except Exception:
        raise HTTPException(400, f"Invalid {what}")


def parse_day(value: Optional[str], tz: int) -> date:
    """Client-supplied YYYY-MM-DD (query/body) → date; today in the caller's timezone when absent. Bad input is a 400, never a 500."""
    if not value:
        return local_today(tz)
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid date; use YYYY-MM-DD")


def user_upload_prefix(user_id) -> str:
    return f"{APP_NAME}/uploads/{user_id}/"


def owns_upload_path(path: Optional[str], user_id) -> bool:
    """True only for a clean storage key inside this user's own upload folder. Rejects traversal, absolute and duplicate-slash
    forms so a path can never resolve to another account's folder while textually containing this user's prefix."""
    if not path or not isinstance(path, str) or len(path) > 300:
        return False
    if path.startswith("/") or "//" in path or "\\" in path or any(seg in ("", ".", "..") for seg in path.split("/")):
        return False
    return path.startswith(user_upload_prefix(user_id))


def is_premium(user: dict) -> bool:
    from subscriptions import verified_premium
    return verified_premium(user)


# --- AI usage tracking ---------------------------------------------------------
def _pool_types(usage_type: str) -> tuple[str, list[str]]:
    pool = AI_POOLS.get(usage_type, usage_type)
    return pool, [t for t, p in AI_POOLS.items() if p == pool] or [usage_type]


def _limit_message(pool: str, limit: int) -> str:
    if pool == "ai_log":
        return f"Nom used today's {limit} free AI logs. Search and barcode logging are always free — or go Premium for more AI logging."
    return f"You've used your {limit} free {pool.replace('_', ' ')}s for today. Premium removes daily usage limits."


async def ai_gate(user: dict, usage_type: str, tz: int) -> Optional[str]:
    """Enforce free-tier daily limits server-side. Premium bypasses.

    Concurrency-safe without transactions: a `reserved` record is inserted FIRST, then ranked by _id among today's
    consumed/in-flight records of the same pool. Only the first `limit` records win, so two simultaneous requests for the
    last remaining use can never both pass. `ai_record` later turns the reservation into ok/error (error does not count)."""
    if is_premium(user):
        return None
    pool, types = _pool_types(usage_type)
    limit = FREE_AI_LIMITS.get(pool, 3)
    start, end = day_bounds(local_today(tz), tz)
    now = now_utc()
    res = await db().ai_usage.insert_one({"user_id": user["_id"], "type": usage_type, "status": "reserved", "created_at": now, "meta": {}})
    docs = await db().ai_usage.find({
        "user_id": user["_id"], "type": {"$in": types}, "created_at": {"$gte": start, "$lt": end},
        "$or": [{"status": "ok"}, {"status": "reserved", "created_at": {"$gte": now - RESERVATION_TTL}}],
    }, {"_id": 1}).sort("_id", 1).to_list(None)
    rank = next((i for i, d in enumerate(docs) if d["_id"] == res.inserted_id), limit)
    if rank >= limit:
        await db().ai_usage.delete_one({"_id": res.inserted_id})
        raise HTTPException(402, _limit_message(pool, limit))
    return str(res.inserted_id)


async def ai_record(user: dict, usage_type: str, status: str, meta: Optional[dict] = None):
    """Finalise the newest in-flight reservation for this user/type (free tier) or insert a fresh record (premium)."""
    updated = await db().ai_usage.find_one_and_update(
        {"user_id": user["_id"], "type": usage_type, "status": "reserved"}, {"$set": {"status": status, "meta": meta or {}}}, sort=[("_id", -1)])
    if updated:
        return str(updated["_id"])
    result = await db().ai_usage.insert_one({
        "user_id": user["_id"], "type": usage_type, "status": status,
        "created_at": now_utc(), "meta": meta or {},
    })
    return str(result.inserted_id)


async def ai_usage_today(user: dict, tz: int) -> dict:
    """Per-type view (legacy keys kept for clients) + the shared `ai_log` pool; pooled types report the pool's numbers."""
    start, end = day_bounds(local_today(tz), tz)
    out = {}
    for key in list(FREE_AI_LIMITS) + list(AI_POOLS):
        pool, types = _pool_types(key)
        used = await db().ai_usage.count_documents({
            "user_id": user["_id"], "type": {"$in": types}, "status": "ok", "created_at": {"$gte": start, "$lt": end}})
        out[key] = {"used": used, "limit": None if is_premium(user) else FREE_AI_LIMITS.get(pool, 3)}
    return out


# Hard cap on a single model call. Must stay under the edge proxy's request timeout so a slow provider yields our own
# friendly JSON 503 instead of the proxy's HTML gateway error page.
AI_CALL_TIMEOUT_S = float(os.environ.get("AI_CALL_TIMEOUT_S", "45"))


async def ai_json(system: str, text: str, image_b64: Optional[str] = None, model: str = "gpt-5.4"):
    """Run a single LLM call and parse the first JSON object/array from the reply."""
    chat = LlmChat(api_key=EMERGENT_LLM_KEY, session_id=f"nomnom-{uuid.uuid4()}", system_message=system).with_model("openai", model)
    msg = UserMessage(text=text, file_contents=[ImageContent(image_base64=image_b64)] if image_b64 else None)

    async def _stream() -> str:
        full = ""
        async for ev in chat.stream_message(msg):
            if isinstance(ev, TextDelta):
                full += ev.content
            elif isinstance(ev, StreamDone):
                break
        return full

    full = await asyncio.wait_for(_stream(), timeout=AI_CALL_TIMEOUT_S)
    m = re.search(r"[\[{].*[\]}]", full.strip(), re.DOTALL)
    if not m:
        raise ValueError("AI returned no JSON")
    return json.loads(m.group(0))


# --- object storage ------------------------------------------------------------
_storage_key: Optional[str] = None


def _init_storage_sync() -> str:
    global _storage_key
    if _storage_key:
        return _storage_key
    r = requests.post(f"{STORAGE_URL}/init", json={"emergent_key": EMERGENT_LLM_KEY}, timeout=30)
    r.raise_for_status()
    _storage_key = r.json()["storage_key"]
    return _storage_key


def put_object_sync(path: str, data: bytes, content_type: str) -> dict:
    global _storage_key
    key = _init_storage_sync()
    r = requests.put(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key, "Content-Type": content_type}, data=data, timeout=120)
    if r.status_code == 503:
        _storage_key = None
        key = _init_storage_sync()
        r = requests.put(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key, "Content-Type": content_type}, data=data, timeout=120)
    r.raise_for_status()
    return r.json()


def get_object_sync(path: str) -> tuple[bytes, str]:
    key = _init_storage_sync()
    r = requests.get(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": key}, timeout=60)
    r.raise_for_status()
    return r.content, r.headers.get("Content-Type", "application/octet-stream")


def list_objects_sync(prefix: str) -> list[str]:
    key = _init_storage_sync()
    r = requests.get(f"{STORAGE_URL}/objects", params={"prefix": prefix}, headers={"X-Storage-Key": key}, timeout=60)
    r.raise_for_status()
    return [o["path"] for o in r.json().get("objects", []) if isinstance(o, dict) and o.get("path")]


def erase_user_uploads_sync(user_id, known_paths: list[str]) -> dict:
    """Account deletion: the storage service has no DELETE, so every object in the user's upload folder is overwritten with an
    empty body — the photo content is gone and only a zero-byte key remains. Paths come from our DB plus a prefix listing so
    orphaned uploads (scan discarded before logging) are covered too. Returns counts only; never raises."""
    prefix = user_upload_prefix(user_id)
    paths = {p for p in known_paths if owns_upload_path(p, user_id)}
    listed_ok = True
    try:
        paths.update(p for p in list_objects_sync(prefix) if owns_upload_path(p, user_id))
    except Exception as e:  # noqa: BLE001 — listing is best-effort; DB-known paths are still erased
        listed_ok = False
        logger.warning("upload listing failed during account deletion: %s", type(e).__name__)
    erased, failed = 0, 0
    for p in paths:
        try:
            put_object_sync(p, b"", "application/octet-stream")
            erased += 1
        except Exception as e:  # noqa: BLE001
            failed += 1
            logger.warning("upload erase failed during account deletion: %s", type(e).__name__)
    return {"erased": erased, "failed": failed, "listed": listed_ok}
