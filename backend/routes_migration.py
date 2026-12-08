"""Data export for leaving Emergent, plus a maintenance switch for the final cutover.

Both are OFF unless configured:
- MIGRATION_EXPORT_TOKEN (long random string): enables /api/admin/export/*. Every call needs
  `Authorization: Bearer <token>`. Used by scripts/import_from_export.py, which runs on your machine.
- MAINTENANCE_MODE=true: every write request (anything but GET/HEAD/OPTIONS) gets a friendly 503, so nothing changes
  while the final copy runs. Export endpoints keep working.

Documents are returned as MongoDB Extended JSON (canonical), so ObjectIds and dates survive the trip unchanged.
Remove MIGRATION_EXPORT_TOKEN as soon as the migration is finished.
"""
import hmac
import os

from bson import ObjectId, json_util
from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from core import db, emergent_get_object_sync, get_object_sync, STORAGE_PROVIDER

router = APIRouter(prefix="/admin/export")
MAX_PAGE = 1000


def maintenance_on() -> bool:
    return os.environ.get("MAINTENANCE_MODE", "").lower() == "true"


def _check(authorization: str | None):
    token = os.environ.get("MIGRATION_EXPORT_TOKEN", "")
    if len(token) < 32:
        raise HTTPException(404, "Not found")  # disabled: look like nothing is here
    given = (authorization or "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(given, token):
        raise HTTPException(401, "Unauthorized")


def _ext_json(payload) -> Response:
    return Response(json_util.dumps(payload, json_options=json_util.CANONICAL_JSON_OPTIONS), media_type="application/json")


@router.get("/collections")
async def list_collections(authorization: str | None = Header(default=None)):
    _check(authorization)
    names = sorted(n for n in await db().list_collection_names() if not n.startswith("system."))
    out = []
    for n in names:
        out.append({"name": n, "count": await db()[n].estimated_document_count(),
                    "indexes": [i for i in (await db()[n].index_information()).items()]})
    return _ext_json({"db": db().name, "maintenance": maintenance_on(), "collections": out})


@router.get("/collection/{name}")
async def export_collection(name: str, after: str | None = Query(default=None), limit: int = Query(default=500, ge=1, le=MAX_PAGE),
                            authorization: str | None = Header(default=None)):
    """Pages through a collection in _id order. Pass the last returned `next_after` to get the next page."""
    _check(authorization)
    if name.startswith("system.") or name not in await db().list_collection_names():
        raise HTTPException(404, "No such collection")
    query = {}
    if after:
        query = {"_id": {"$gt": json_util.loads(after)}}
    docs = await db()[name].find(query).sort("_id", 1).limit(limit).to_list(limit)
    next_after = json_util.dumps(docs[-1]["_id"], json_options=json_util.CANONICAL_JSON_OPTIONS) if len(docs) == limit else None
    return _ext_json({"docs": docs, "next_after": next_after})


@router.get("/photo-paths")
async def photo_paths(authorization: str | None = Header(default=None)):
    _check(authorization)
    paths = set(p for p in await db().food_logs.distinct("image_path") if p)
    paths |= set(p for p in await db().ai_usage.distinct("meta.image_path") if p)
    return JSONResponse({"paths": sorted(paths)})


@router.get("/photo")
async def photo(path: str, authorization: str | None = Header(default=None)):
    _check(authorization)
    if ".." in path or not path.startswith(os.environ.get("APP_NAME", "nomnom") + "/"):
        raise HTTPException(400, "Bad path")
    getter = emergent_get_object_sync if STORAGE_PROVIDER == "emergent" else get_object_sync
    try:
        content, ctype = await run_in_threadpool(getter, path)
    except Exception:
        raise HTTPException(404, "Missing object")
    return Response(content=content, media_type=ctype)


_ = ObjectId  # json_util relies on bson types; keep import explicit for readers
