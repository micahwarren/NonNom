"""Regression: private meal photos are only ever served to the account that uploaded them.

Two defects fixed (both would have let one account read another account's photo if it learned the storage path):
1. POST /food[/batch] accepted any `image_path`; a log referencing another user's photo then satisfied the /files ownership lookup.
2. GET /files checked ownership with a substring test, which an encoded '..' segment could satisfy while resolving elsewhere.
"""
import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx

import core
import routes_food
import routes_tracking
from core import owns_upload_path


@pytest_asyncio.fixture
async def two_accounts(harness, monkeypatch):
    client, database, _ = harness
    app = FastAPI()
    app.include_router(routes_food.router, prefix="/api")
    app.include_router(routes_tracking.router, prefix="/api")
    app.include_router(__import__("routes_auth").router, prefix="/api")
    store = {}
    monkeypatch.setattr(routes_tracking, "get_object_sync", lambda path: (store[path], "image/jpeg"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        acct = []
        for tag in ("a", "b"):
            r = await c.post("/api/auth/signup", json={"email": f"{tag}@example.com", "password": "pw-123456", "name": tag.upper(), "accept_terms": True})
            assert r.status_code == 201
            uid = r.json()["user"]["id"]
            path = f"{core.APP_NAME}/uploads/{uid}/photo.jpg"
            store[path] = f"PHOTO-{tag}".encode()
            acct.append({"id": uid, "h": {"Authorization": "Bearer " + r.json()["access_token"]}, "path": path, "bytes": store[path]})
        yield c, acct[0], acct[1]


def test_owns_upload_path_rules():
    uid = "0123456789abcdef01234567"
    mine = f"{core.APP_NAME}/uploads/{uid}/x.jpg"
    assert owns_upload_path(mine, uid)
    for bad in (f"{core.APP_NAME}/uploads/{uid}/../other/x.jpg", f"{core.APP_NAME}/uploads/{uid}//x.jpg", f"/{mine}", f"{core.APP_NAME}/uploads/other/x.jpg",
                f"{core.APP_NAME}/uploads/{uid}/./x.jpg", f"other/{core.APP_NAME}/uploads/{uid}/x.jpg", f"{core.APP_NAME}/uploads/{uid}/", "", None, mine.replace("/", "\\")):
        assert not owns_upload_path(bad, uid), bad


@pytest.mark.asyncio
async def test_food_log_cannot_reference_another_accounts_photo(two_accounts):
    c, a, b = two_accounts
    single = await c.post("/api/food", headers=a["h"], json={"name": "x", "calories": 1, "image_path": b["path"]})
    batch = await c.post("/api/food/batch", headers=a["h"], json={"items": [{"name": "x", "calories": 1}], "image_path": b["path"]})
    assert single.status_code == 403 and batch.status_code == 403
    assert await core.db().food_logs.count_documents({"image_path": b["path"], "user_id": {"$ne": core.ObjectId(b["id"])}}) == 0
    # own photo still logs fine
    own = await c.post("/api/food", headers=a["h"], json={"name": "mine", "calories": 1, "image_path": a["path"]})
    assert own.status_code == 201 and own.json()["image_path"] == a["path"]


@pytest.mark.asyncio
async def test_files_endpoint_serves_only_own_folder(two_accounts):
    c, a, b = two_accounts
    ok = await c.get(f"/api/files/{a['path']}", headers=a["h"])
    assert ok.status_code == 200 and ok.content == a["bytes"]
    for path in (b["path"],
                 f"{core.APP_NAME}/uploads/{a['id']}/../{b['id']}/photo.jpg",          # traversal that textually contains A's prefix
                 f"{core.APP_NAME}/uploads/{a['id']}/%2e%2e/{b['id']}/photo.jpg",      # encoded traversal (decoded by the router)
                 f"{b['path']}/uploads/{a['id']}/"):                                  # B's path with A's prefix appended
        r = await c.get(f"/api/files/{path}", headers=a["h"])
        assert r.status_code == 404, path
        assert b["bytes"] not in r.content
    # B's own access is unaffected, and A's token as a query param doesn't help either
    assert (await c.get(f"/api/files/{b['path']}", headers=b["h"])).content == b["bytes"]
    assert (await c.get(f"/api/files/{b['path']}", params={"token": a["h"]["Authorization"].split()[1]})).status_code == 404
    assert (await c.get(f"/api/files/{b['path']}")).status_code == 401
