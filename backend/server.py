"""NomNom API entrypoint. Routes live in routes_*.py; shared helpers in core.py; nutrition logic in nutrition.py."""
from contextlib import asynccontextmanager
import logging
import os
import re

from fastapi import APIRouter, FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from core import connect_db, close_db, password_hash, logger
from routes_auth import router as auth_router, new_user_doc
from routes_food import router as food_router
from routes_tracking import router as tracking_router
from routes_migration import router as migration_router, maintenance_on
from routes_social import router as social_router
from routes_mood import router as mood_router
from password_recovery import router as recovery_router
from push import router as push_router, start_scheduler, ensure_indexes as push_indexes


class _RedactSecretsFilter(logging.Filter):
    """Access/error logs must never carry credentials: session JWTs passed as ?token= (web image loads), provider API keys
    that third-party client errors sometimes echo in URLs, and the SendGrid/Emergent key formats."""
    _patterns = (
        (re.compile(r"(token=)[^&\s\"']+"), r"\1[redacted]"),
        (re.compile(r"(api_key=)[^&\s\"']+"), r"\1[redacted]"),
        (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "[redacted-jwt]"),
        (re.compile(r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}"), "[redacted-key]"),
        (re.compile(r"\bsk-emergent-[A-Za-z0-9]{4,}"), "[redacted-key]"),
        (re.compile(r"(Bearer\s+)[A-Za-z0-9_\-\.=]{16,}"), r"\1[redacted]"),
    )

    def _clean(self, value):
        if isinstance(value, str):
            for pat, repl in self._patterns:
                value = pat.sub(repl, value)
        return value

    def filter(self, record: logging.LogRecord) -> bool:
        # Redact in place. With args present only the args are cleaned (the msg is a %-format template); otherwise the msg itself.
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(self._clean(a) for a in record.args)
            elif isinstance(record.args, dict):
                record.args = {k: self._clean(v) for k, v in record.args.items()}
        elif isinstance(record.msg, str):
            record.msg = self._clean(record.msg)
        return True


def _install_log_redaction():
    f = _RedactSecretsFilter()
    for name in ("uvicorn.access", "uvicorn.error", "uvicorn", "nomnom", "httpx", ""):
        lg = logging.getLogger(name)
        lg.addFilter(f)
        for h in lg.handlers:
            h.addFilter(f)


_install_log_redaction()


@asynccontextmanager
async def lifespan(app: FastAPI):
    db = connect_db()
    await db.users.create_index("email", unique=True)
    await db.users.create_index("username", sparse=True)
    await db.users.create_index([("auth_providers.provider", 1), ("auth_providers.subject", 1)], sparse=True)
    for coll in ("food_logs", "water_logs", "exercise_logs", "weight_logs", "ai_usage", "analytics_events"):
        await db[coll].create_index([("user_id", 1), ("logged_at" if coll not in ("ai_usage", "analytics_events") else "created_at", -1)])
    await db.product_cache.create_index("barcode", unique=True)
    await db.search_cache.create_index("q", unique=True)
    await db.users.create_index("invite_code", sparse=True)
    await db.friendships.create_index("users")
    await db.blocks.create_index([("blocker", 1), ("blocked", 1)], unique=True)
    await db.social_posts.create_index("dedupe_key", unique=True)
    await db.social_posts.create_index([("user_id", 1), ("_id", -1)])
    await db.saved_meals.create_index("user_id")
    await db.referrals.create_index("invitee_id", unique=True)
    await db.mood_checkins.create_index([("user_id", 1), ("date", -1)], unique=True)
    await db.target_history.create_index([("user_id", 1), ("effective_from", 1)], unique=True)
    await db.auth_rate_limits.create_index("expires_at", expireAfterSeconds=0)
    if os.getenv("ENABLE_DEMO_ACCOUNT", "false").lower() == "true" and os.getenv("DEMO_ACCOUNT_PASSWORD") and not await db.users.find_one({"email": "demo@nomnom.app"}):
        doc = new_user_doc("demo@nomnom.app", os.environ["DEMO_ACCOUNT_PASSWORD"], "Demo")
        doc["username"] = "demo"
        doc["is_demo_account"] = True
        await db.users.insert_one(doc)
        logger.info("Seeded demo user")
    await push_indexes()
    scheduler = start_scheduler()
    yield
    scheduler.cancel()
    close_db()


app = FastAPI(title="NomNom API", lifespan=lifespan)


@app.exception_handler(RequestValidationError)
async def _validation_error(_request, exc: RequestValidationError):
    # Default handler echoes the raw client `input` back; with NaN/Infinity that isn't JSON-serialisable (→ 500), and echoing
    # request bodies is unnecessary anyway. Return only location + message.
    errors = [{"loc": [str(p) for p in e.get("loc", [])], "msg": e.get("msg", "invalid"), "type": e.get("type", "value_error")} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": errors})
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

api = APIRouter(prefix="/api")


@api.get("/")
async def root():
    return {"app": "NomNom", "status": "ok"}


api.include_router(auth_router)
api.include_router(recovery_router)
api.include_router(food_router)
api.include_router(tracking_router)
api.include_router(social_router)
api.include_router(mood_router)
api.include_router(push_router)
api.include_router(migration_router)  # off unless MIGRATION_EXPORT_TOKEN is set
app.include_router(api)


@app.middleware("http")
async def _maintenance(request, call_next):
    # MAINTENANCE_MODE=true freezes writes during the final copy to the new backend. Exports keep working.
    if maintenance_on() and request.method not in ("GET", "HEAD", "OPTIONS") and "/admin/export/" not in request.url.path:
        return JSONResponse(status_code=503, content={"detail": "NomNom is moving to a new home. Please try again in a few minutes."})
    return await call_next(request)
# Brand assets (e.g. exported Nom logo PNGs) — served at /api/static/<file>
app.mount("/api/static", StaticFiles(directory=os.path.join(os.path.dirname(__file__), "static"), check_dir=False), name="static")
