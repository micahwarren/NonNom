"""Authorized account-deletion / data-erasure QA against the local test backend. Throwaway accounts only; prints counts, never values."""
import asyncio, sys, uuid
sys.path.insert(0, "/app/backend")
from dotenv import load_dotenv
load_dotenv("/app/backend/.env")
import httpx, requests
from bson import ObjectId
from starlette.concurrency import run_in_threadpool
import core

BASE = "http://localhost:8001/api"
RUN = uuid.uuid4().hex[:6]
OUT = []


def rec(check, ok, note=""):
    OUT.append((check, ok, note))


async def mk(c, tag, invite=None):
    body = {"email": f"delqa-{tag}-{RUN}@example.com", "password": f"Pw-{uuid.uuid4().hex}", "name": f"QA {tag}", "accept_terms": True}
    if invite:
        body["invite_code"] = invite
    r = await c.post(f"{BASE}/auth/signup", json=body); r.raise_for_status()
    tok = r.json()["access_token"]
    h = {"Authorization": f"Bearer {tok}", "X-TZ-Offset": "0"}
    await c.post(f"{BASE}/me/onboarding", headers=h, json={"name": f"QA {tag}", "profile": {"goal": "lose", "age": 33, "height_cm": 172, "weight_kg": 80, "sex": "male", "activity_level": "moderate", "units": "metric"}})
    await c.patch(f"{BASE}/me", headers=h, json={"username": f"delqa{tag.lower()}{RUN}"})
    return {"tag": tag, "h": h, "tok": tok, "email": body["email"], "id": r.json()["user"]["id"], "oid": ObjectId(r.json()["user"]["id"])}


async def populate(c, u):
    h = u["h"]
    for i in range(3):
        await c.post(f"{BASE}/food", headers=h, json={"name": f"meal {i}", "calories": 300 + i, "protein_g": 20, "meal": "lunch"})
    await c.post(f"{BASE}/water", headers=h, json={"amount_ml": 300})
    await c.post(f"{BASE}/weight", headers=h, json={"weight_kg": 79.5})
    await c.post(f"{BASE}/exercise", headers=h, json={"activity": "Running", "duration_min": 30, "calories_burned": 300, "activity_key": "running"})
    await c.post(f"{BASE}/mood/checkin", headers=h, json={"states": ["happy"], "text": None})
    await c.post(f"{BASE}/saved-meals", headers=h, json={"name": "fav", "calories": 500, "protein_g": 30, "carbs_g": 40, "fat_g": 20})
    await c.post(f"{BASE}/buddy/equip", headers=h, json={"category": "shape", "cosmetic_id": "shape_squircle"})
    await c.patch(f"{BASE}/me/notifications", headers=h, json={"lunch": True})
    await c.patch(f"{BASE}/me/privacy", headers=h, json={"show_streak": False})
    await c.patch(f"{BASE}/me", headers=h, json={"targets": {"calories": 2000}})  # second target_history snapshot path
    await c.post(f"{BASE}/analytics/events", headers=h, json={"events": [{"name": "qa_event", "props": {}}]})
    await c.get(f"{BASE}/achievements", headers=h)
    await c.get(f"{BASE}/social/invite", headers=h)
    # two photos: one logged, one orphaned (scanned then discarded)
    u["photos"] = []
    for kind in ("logged", "orphan"):
        p = f"{core.APP_NAME}/uploads/{u['id']}/{uuid.uuid4()}.jpg"
        await run_in_threadpool(core.put_object_sync, p, f"PRIVATE-{kind}-{RUN}".encode(), "image/jpeg")
        sid = await core.ai_record({"_id": u["oid"]}, "meal_photo_scan", "ok", {"items": 1, "image_path": p, "refundable": True, "scan_state": "unused"})
        if kind == "logged":
            r = await c.post(f"{BASE}/food", headers=h, json={"name": "photo meal", "calories": 400, "source": "photo", "image_path": p, "scan_id": sid}); assert r.status_code == 201, r.text
        else:
            await c.post(f"{BASE}/food/photo/{sid}/discard", headers=h)
        u["photos"].append(p)
    # AI usage of other types, push registration marker + push_log, subscription cache fields, social post
    await core.ai_record({"_id": u["oid"]}, "natural_language_parse", "ok", {"items": 2})
    await core.db().users.update_one({"_id": u["oid"]}, {"$set": {"push_registered_at": core.now_utc(), "push_platform": "ios", "tz_offset": 0,
                                                                   "entitlement_verified_at": core.now_utc(), "entitlement_source": "revenuecat_check"}})
    await core.db().push_log.insert_one({"user_id": u["oid"], "kind": "streak", "day": "2026-09-30", "created_at": core.now_utc()})
    ins = await core.db().social_posts.insert_one({"user_id": u["oid"], "kind": "streak", "text": f"post by {u['tag']}", "meta": {}, "created_at": core.now_utc(), "dedupe_key": f"delqa-{u['tag']}-{RUN}", "reactions": []})
    u["post_id"] = str(ins.inserted_id)


async def references(uid: ObjectId, id_str: str) -> dict:
    """Count documents in EVERY collection that reference this account anywhere (ObjectId or string form)."""
    out = {}
    db = core.db()
    for name in sorted(await db.list_collection_names()):
        n = 0
        async for d in db[name].find({}):
            s = repr(d)
            if id_str in s:
                n += 1
        if n:
            out[name] = n
    return out


def storage_state(uid_str) -> list[tuple[int]]:
    try:
        key = core._init_storage_sync()
        r = requests.get(f"{core.STORAGE_URL}/objects", params={"prefix": core.user_upload_prefix(uid_str)}, headers={"X-Storage-Key": key}, timeout=30)
        return sorted(o["size"] for o in r.json().get("objects", []))
    except Exception as e:
        return [f"list-error {type(e).__name__}"]


async def main():
    core.connect_db()
    db = core.db()
    async with httpx.AsyncClient(timeout=60) as c:
        X = await mk(c, "X"); Y = await mk(c, "Y")
        await populate(c, X); await populate(c, Y)
        # social graph: X<->Y friends, mutual reactions, X blocks nobody; Y blocks W later; referrals both directions
        invX = (await c.get(f"{BASE}/social/invite", headers=X["h"])).json()["code"]
        invY = (await c.get(f"{BASE}/social/invite", headers=Y["h"])).json()["code"]
        Z = await mk(c, "Z", invite=invX)                       # Z joined via X's invite  → referrals.referrer_id = X
        await c.post(f"{BASE}/social/invite/redeem", headers=X["h"], json={"code": invY})  # X redeemed Y's invite → referrals.invitee_id = X, auto-friends X<->Y
        await c.post(f"{BASE}/social/posts/{Y['post_id']}/react", headers=X["h"], json={"type": "fire"})
        await c.post(f"{BASE}/social/posts/{X['post_id']}/react", headers=Y["h"], json={"type": "nice"})
        W = await mk(c, "W")
        await c.post(f"{BASE}/social/block", headers=W["h"], json={"user_id": X["id"]})   # W blocked X → blocks.blocked = X
        await c.post(f"{BASE}/social/block", headers=X["h"], json={"user_id": Z["id"]})   # X blocked Z → blocks.blocker = X

        before = await references(X["oid"], X["id"])
        st_before = storage_state(X["id"])
        y_before = await references(Y["oid"], Y["id"])
        globals_before = {n: await db[n].count_documents({}) for n in ("search_cache", "product_cache", "auth_rate_limits")}
        y_food_before = (await c.get(f"{BASE}/food", headers=Y["h"])).json()["count"]
        print("BEFORE deletion — collections referencing X:", before)
        print("BEFORE deletion — X upload object sizes (bytes):", st_before)

        # --- delete via the normal API ---
        r = await c.delete(f"{BASE}/me", headers=X["h"])
        rec("DELETE /me returns 200", r.status_code == 200, f"HTTP {r.status_code} photos_erased={r.json().get('photos_erased')}")

        after = await references(X["oid"], X["id"])
        st_after = storage_state(X["id"])
        print("AFTER deletion — collections referencing X:", after)
        print("AFTER deletion — X upload object sizes (bytes):", st_after)
        allowed_after = {"referrals"}  # only the anonymized invite row for Z may still mention X? (checked precisely below)
        rec("no NomNom collection still references X (except anonymized referral)", set(after) <= allowed_after, str(after))
        ref_rows = [d async for d in db.referrals.find({"$or": [{"referrer_id": X["oid"]}, {"invitee_id": X["oid"]}]})]
        rec("referrals: X as invitee deleted, X as referrer anonymized (referrer_id=None)", not ref_rows and await db.referrals.count_documents({"invitee_id": Z["oid"], "referrer_id": None, "anonymized": True}) == 1, f"rows still linking X: {len(ref_rows)}")
        rec("users doc gone", await db.users.count_documents({"_id": X["oid"]}) == 0)
        rec("all upload objects overwritten to 0 bytes", bool(st_after) and all(s == 0 for s in st_after) and len(st_after) == len(st_before), f"{st_before} → {st_after}")
        for p in X["photos"]:
            content, _ = await run_in_threadpool(core.get_object_sync, p)
            rec(f"photo content erased ({'logged' if p == X['photos'][0] else 'orphan'})", len(content) == 0, f"{len(content)} bytes")
        rec("deleted user's photo not retrievable via /files with another account", (await c.get(f"{BASE}/files/{X['photos'][0]}", headers=Y["h"])).status_code == 404)
        rec("deleted user's photo not retrievable via /files without auth", (await c.get(f"{BASE}/files/{X['photos'][0]}")).status_code == 401)

        # --- auth after deletion ---
        codes = {p: (await c.get(f"{BASE}{p}", headers=X["h"])).status_code for p in ("/auth/me", "/food", "/progress", "/social/feed")}
        rec("old JWT rejected everywhere (401)", all(v == 401 for v in codes.values()), str(codes))
        rec("old JWT cannot re-delete (idempotent/safe, 401)", (await c.delete(f"{BASE}/me", headers=X["h"])).status_code == 401)
        rec("login with deleted account fails (401)", (await c.post(f"{BASE}/auth/login", json={"email": X["email"], "password": "whatever-123"})).status_code == 401)
        fp = await c.post(f"{BASE}/auth/forgot-password", json={"email": X["email"]})
        rec("forgot-password gives neutral 200 and creates nothing", fp.status_code == 200 and await db.users.count_documents({"email": X["email"]}) == 0, f"HTTP {fp.status_code}")
        rp = await c.post(f"{BASE}/auth/reset-password", json={"email": X["email"], "code": "00000000", "password": "NewPass-123456"})
        rec("reset-password cannot restore/access deleted account", rp.status_code in (400, 401, 404, 429) and await db.users.count_documents({"email": X["email"]}) == 0, f"HTTP {rp.status_code}")

        # --- other users unaffected / social cleanup ---
        y_after = await references(Y["oid"], Y["id"])
        rec("Y's own records unchanged in count (except X's friendship/reaction removed)", (await c.get(f"{BASE}/food", headers=Y["h"])).json()["count"] == y_food_before and (await c.get(f"{BASE}/auth/me", headers=Y["h"])).status_code == 200, f"{y_before} → {y_after}")
        fr = (await c.get(f"{BASE}/social/friends", headers=Y["h"])).json()
        rec("Y's friend list no longer contains X", not any(f["id"] == X["id"] for f in fr["friends"] + fr["incoming"] + fr["outgoing"]))
        ypost = await db.social_posts.find_one({"_id": ObjectId(Y["post_id"])})
        rec("X's reaction removed from Y's post", not any(r["user_id"] == X["oid"] for r in ypost.get("reactions", [])))
        rec("X's post (with Y's reaction) deleted", await db.social_posts.count_documents({"_id": ObjectId(X["post_id"])}) == 0)
        rec("W's block of X removed; X's block of Z removed", await db.blocks.count_documents({"$or": [{"blocker": X["oid"]}, {"blocked": X["oid"]}]}) == 0)
        rec("Z still exists and Z's own data intact", (await c.get(f"{BASE}/auth/me", headers=Z["h"])).status_code == 200)
        rec("Y's photo objects untouched", all(s > 0 for s in storage_state(Y["id"])), str(storage_state(Y["id"])))

        # --- cannot delete someone else; shared data untouched ---
        r = await c.delete(f"{BASE}/me", headers=W["h"], params={"user_id": Y["id"], "id": Y["id"]})
        rec("DELETE /me with another user's id in query deletes only the caller", r.status_code == 200 and await db.users.count_documents({"_id": Y["oid"]}) == 1 and await db.users.count_documents({"_id": W["oid"]}) == 0)
        globals_after = {n: await db[n].count_documents({}) for n in ("search_cache", "product_cache", "auth_rate_limits")}
        rec("shared/global collections untouched (search_cache, product_cache)", globals_before["search_cache"] == globals_after["search_cache"] and globals_before["product_cache"] == globals_after["product_cache"], f"{globals_before} → {globals_after}")
        rec("cosmetics catalog / legal docs still served", (await c.get(f"{BASE}/buddy/cosmetics", headers=Y["h"])).status_code == 200 and (await c.get(f"{BASE}/legal/privacy")).status_code == 200)

        # cleanup remaining throwaways
        for u in (Y, Z):
            await c.delete(f"{BASE}/me", headers=u["h"])
        await db.referrals.delete_many({"code": {"$in": [invX, invY]}})
    fails = [o for o in OUT if not o[1]]
    print(f"\nRUN {RUN}: {len(OUT)} checks, {len(fails)} FAILED")
    for check, ok, note in OUT:
        print(f"  {'PASS' if ok else 'FAIL'} {check}" + (f"  [{note}]" if note else ""))


asyncio.run(main())
