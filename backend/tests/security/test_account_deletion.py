"""Regression: account deletion erases every NomNom-controlled record of the user (incl. target_history, push_log and the
contents of uploaded meal photos), leaves other users and shared data alone, and the invite auto-friend path no longer 500s."""
import pytest
from bson import ObjectId
from fastapi import FastAPI
import httpx

import core
import routes_auth
import routes_social

pytestmark = pytest.mark.asyncio

USER_COLLECTIONS = ("food_logs", "water_logs", "exercise_logs", "weight_logs", "ai_usage", "analytics_events", "mood_checkins",
                    "saved_meals", "social_posts", "target_history", "push_log")


async def signup(client, email):
    r = await client.post("/api/auth/signup", json={"email": email, "password": "pw-123456", "name": "T", "accept_terms": True})
    assert r.status_code == 201, r.text
    return ObjectId(r.json()["user"]["id"]), {"Authorization": "Bearer " + r.json()["access_token"]}


async def test_delete_account_erases_all_user_collections_and_photos(harness, monkeypatch):
    client, database, _ = harness
    erased = []
    monkeypatch.setattr(routes_auth, "erase_user_uploads_sync", lambda uid, paths: (erased.append((uid, sorted(set(paths)))) or {"erased": len(set(paths)), "failed": 0, "listed": True}))
    me, h = await signup(client, "gone@example.com")
    other, oh = await signup(client, "stays@example.com")
    photo = f"{core.APP_NAME}/uploads/{me}/a.jpg"
    orphan = f"{core.APP_NAME}/uploads/{me}/orphan.jpg"
    for uid in (me, other):
        for coll in USER_COLLECTIONS:
            await database[coll].insert_one({"user_id": uid, "x": 1})
    await database.food_logs.insert_one({"user_id": me, "name": "photo", "image_path": photo})
    await database.ai_usage.insert_one({"user_id": me, "type": "meal_photo_scan", "meta": {"image_path": orphan}})
    await database.friendships.insert_one({"users": [me, other], "status": "accepted"})
    await database.blocks.insert_many([{"blocker": me, "blocked": other}, {"blocker": other, "blocked": me}])
    await database.social_posts.insert_one({"user_id": other, "text": "p", "reactions": [{"user_id": me, "type": "fire"}, {"user_id": other, "type": "nice"}]})
    await database.referrals.insert_many([{"referrer_id": me, "invitee_id": other, "code": "C1"}, {"referrer_id": other, "invitee_id": me, "code": "C2"}])
    await database.search_cache.insert_one({"q": "apple", "results": []})

    r = await client.delete("/api/me", headers=h)
    assert r.status_code == 200 and r.json()["photos_erased"] == 2

    # nothing anywhere still points at the deleted account
    for coll in USER_COLLECTIONS:
        assert await database[coll].count_documents({"user_id": me}) == 0, coll
        assert await database[coll].count_documents({"user_id": other}) >= 1, coll
    assert await database.users.count_documents({"_id": me}) == 0
    assert await database.friendships.count_documents({"users": me}) == 0
    assert await database.blocks.count_documents({"$or": [{"blocker": me}, {"blocked": me}]}) == 0
    post = await database.social_posts.find_one({"user_id": other, "text": "p"})
    assert [x["user_id"] for x in post["reactions"]] == [other]
    assert await database.referrals.count_documents({"invitee_id": me}) == 0
    assert await database.referrals.find_one({"invitee_id": other}) == {**(await database.referrals.find_one({"invitee_id": other})), "referrer_id": None, "anonymized": True}
    assert await database.search_cache.count_documents({}) == 1
    # both the logged photo and the orphaned scan upload were handed to the eraser
    assert erased == [(me, sorted([photo, orphan]))]
    # session/login are dead, second delete is a clean 401, other user unaffected
    assert (await client.get("/api/auth/me", headers=h)).status_code == 401
    assert (await client.delete("/api/me", headers=h)).status_code == 401
    assert (await client.post("/api/auth/login", json={"email": "gone@example.com", "password": "pw-123456"})).status_code == 401
    assert (await client.get("/api/auth/me", headers=oh)).status_code == 200


def test_erase_user_uploads_overwrites_only_own_folder(monkeypatch):
    uid = ObjectId()
    writes = []
    monkeypatch.setattr(core, "list_objects_sync", lambda prefix: [f"{core.APP_NAME}/uploads/{uid}/listed.jpg", f"{core.APP_NAME}/uploads/{ObjectId()}/not-mine.jpg"])
    monkeypatch.setattr(core, "put_object_sync", lambda path, data, ct: writes.append((path, data)))
    out = core.erase_user_uploads_sync(uid, [f"{core.APP_NAME}/uploads/{uid}/known.jpg", f"{core.APP_NAME}/uploads/{ObjectId()}/foreign.jpg", None])
    assert out == {"erased": 2, "failed": 0, "listed": True}
    assert sorted(p for p, _ in writes) == sorted([f"{core.APP_NAME}/uploads/{uid}/known.jpg", f"{core.APP_NAME}/uploads/{uid}/listed.jpg"])
    assert all(data == b"" for _, data in writes)


async def test_signup_with_invite_code_auto_friends_without_error(harness):
    client, database, _ = harness
    app = FastAPI()
    app.include_router(routes_auth.router, prefix="/api")
    app.include_router(routes_social.router, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        ref, rh = await signup(c, "ref@example.com")
        code = (await c.get("/api/social/invite", headers=rh)).json()["code"]
        r = await c.post("/api/auth/signup", json={"email": "new@example.com", "password": "pw-123456", "name": "N", "accept_terms": True, "invite_code": code})
        assert r.status_code == 201, r.text  # previously 500: conflicting upsert on friendships.users
        new = ObjectId(r.json()["user"]["id"])
        rel = await database.friendships.find_one({"users": {"$all": [ref, new]}})
        assert rel and rel["status"] == "accepted" and rel["via"] == "invite"
        assert await database.referrals.count_documents({"referrer_id": ref, "invitee_id": new}) == 1
        # redeeming again onto an existing relationship updates instead of duplicating
        third, th = await signup(c, "third@example.com")
        await database.friendships.insert_one({"users": [ref, third], "requester": third, "status": "pending"})
        assert (await c.post("/api/social/invite/redeem", headers=th, json={"code": code})).status_code == 200
        assert await database.friendships.count_documents({"users": {"$all": [ref, third]}}) == 1
        assert (await database.friendships.find_one({"users": {"$all": [ref, third]}}))["status"] == "accepted"
