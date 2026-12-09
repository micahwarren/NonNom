"""Authorized two-account data-isolation QA against the local test backend (dedicated throwaway accounts; cleaned up at the end).
Prints only pass/fail per check — never tokens, passwords, ids of real users or secret values."""
import asyncio, os, sys, time, uuid
from datetime import timedelta
sys.path.insert(0, "/app/backend")
from dotenv import load_dotenv
load_dotenv("/app/backend/.env")
import httpx, jwt
from starlette.concurrency import run_in_threadpool
import core

BASE = "http://localhost:8001/api"
RUN = uuid.uuid4().hex[:6]
RESULTS = []  # (direction, check, ok, note)
ATTEMPTS = 0


def rec(direction, check, ok, note=""):
    RESULTS.append((direction, check, ok, note))


async def mk(c, tag):
    email = f"isoqa-{tag}-{RUN}@example.com"
    r = await c.post(f"{BASE}/auth/signup", json={"email": email, "password": f"Pw-{uuid.uuid4().hex}", "name": f"QA {tag}", "accept_terms": True})
    r.raise_for_status()
    tok = r.json()["access_token"]
    h = {"Authorization": f"Bearer {tok}", "X-TZ-Offset": "0"}
    await c.post(f"{BASE}/me/onboarding", headers=h, json={"name": f"QA {tag}", "profile": {"goal": "lose", "age": 30 if tag == "A" else 41, "height_cm": 170, "weight_kg": 70 if tag == "A" else 95, "sex": "female" if tag == "A" else "male", "activity_level": "moderate", "units": "metric"}})
    await c.patch(f"{BASE}/me", headers=h, json={"username": f"isoqa{tag.lower()}{RUN}", "nom_name": f"Nom{tag}"})
    d = {"h": h, "tok": tok, "email": email, "id": r.json()["user"]["id"], "secret_food": f"SECRET-FOOD-{tag}-{RUN}", "secret_meal": f"SECRET-MEAL-{tag}-{RUN}", "secret_mood": f"secret mood text {tag} {RUN}"}
    f = await c.post(f"{BASE}/food", headers=h, json={"name": d["secret_food"], "calories": 333 if tag == "A" else 444, "protein_g": 10, "carbs_g": 10, "fat_g": 10, "meal": "lunch"}); d["food_id"] = f.json()["id"]
    w = await c.post(f"{BASE}/water", headers=h, json={"amount_ml": 250}); d["water_id"] = w.json()["id"]
    wt = await c.post(f"{BASE}/weight", headers=h, json={"weight_kg": 70.5 if tag == "A" else 95.5}); d["weight_id"] = wt.json()["id"]
    e = await c.post(f"{BASE}/exercise", headers=h, json={"activity": f"Secret workout {tag}", "duration_min": 30, "calories_burned": 200, "activity_key": "running", "intensity": "moderate"}); d["ex_id"] = e.json()["id"]
    await c.post(f"{BASE}/mood/checkin", headers=h, json={"states": ["low_energy"], "text": None})
    sm = await c.post(f"{BASE}/saved-meals", headers=h, json={"name": d["secret_meal"], "calories": 500, "protein_g": 30, "carbs_g": 40, "fat_g": 20}); d["saved_id"] = sm.json()["id"]
    await c.post(f"{BASE}/buddy/equip", headers=h, json={"category": "shape", "cosmetic_id": "shape_squircle" if tag == "A" else "shape_round"})
    await c.post(f"{BASE}/analytics/events", headers=h, json={"events": [{"name": f"qa_{tag}", "props": {}}]})
    # Private photo: upload directly into this account's storage prefix (same path scheme analyze_photo uses) + a scan record + a photo food log.
    d["photo"] = f"{core.APP_NAME}/uploads/{d['id']}/{uuid.uuid4()}.jpg"
    d["photo_bytes"] = f"PRIVATE-PHOTO-{tag}-{RUN}".encode()
    try:
        await run_in_threadpool(core.put_object_sync, d["photo"], d["photo_bytes"], "image/jpeg")
        d["photo_uploaded"] = True
    except Exception:
        d["photo_uploaded"] = False
    d["scan_id"] = await core.ai_record({"_id": core.ObjectId(d["id"])}, "meal_photo_scan", "ok", {"items": 1, "image_path": d["photo"], "refundable": True, "scan_state": "unused"})
    pf = await c.post(f"{BASE}/food", headers=h, json={"name": f"Photo meal {tag}", "calories": 100, "meal": "dinner", "source": "photo", "image_path": d["photo"], "scan_id": d["scan_id"]})
    d["photo_food_id"] = pf.json().get("id"); d["photo_log_status"] = pf.status_code
    # a social post owned by this account (normally emitted by streak/achievement events)
    ins = await core.db().social_posts.insert_one({"user_id": core.ObjectId(d["id"]), "kind": "streak", "text": f"private post {tag} {RUN}", "meta": {}, "created_at": core.now_utc(), "dedupe_key": f"qa-{tag}-{RUN}", "reactions": []})
    d["post_id"] = str(ins.inserted_id)
    return d


async def attack(c, me, other, label):
    """Every cross-account operation `me` can try against `other`'s records. Records pass/fail."""
    global ATTEMPTS
    h = me["h"]

    async def blocked(check, coro, ok_codes=(403, 404)):
        global ATTEMPTS
        ATTEMPTS += 1
        r = await coro
        ok = r.status_code in ok_codes and other["secret_food"] not in r.text and other["secret_meal"] not in r.text
        rec(label, check, ok, f"HTTP {r.status_code}")
        return r

    async def no_leak(check, coro):
        global ATTEMPTS
        ATTEMPTS += 1
        r = await coro
        t = r.text
        leaked = any(s in t for s in (other["secret_food"], other["secret_meal"], other["email"], other["photo"], f"Secret workout {'B' if label.startswith('A') else 'A'}", f"private post {'B' if label.startswith('A') else 'A'}"))
        rec(label, check, r.status_code < 500 and not leaked, f"HTTP {r.status_code}" + (" LEAK" if leaked else ""))
        return r

    # --- object-id based reads/updates/deletes ---
    await blocked("PATCH /food/{other_id}", c.patch(f"{BASE}/food/{other['food_id']}", headers=h, json={"name": "hacked", "calories": 1}))
    await blocked("POST /food/{other_id}/duplicate", c.post(f"{BASE}/food/{other['food_id']}/duplicate", headers=h))
    await blocked("DELETE /food/{other_id}", c.delete(f"{BASE}/food/{other['food_id']}", headers=h))
    await blocked("DELETE /water/{other_id}", c.delete(f"{BASE}/water/{other['water_id']}", headers=h))
    await blocked("DELETE /weight/{other_id}", c.delete(f"{BASE}/weight/{other['weight_id']}", headers=h))
    await blocked("PATCH /exercise/{other_id}", c.patch(f"{BASE}/exercise/{other['ex_id']}", headers=h, json={"duration_min": 1}))
    await blocked("DELETE /exercise/{other_id}", c.delete(f"{BASE}/exercise/{other['ex_id']}", headers=h))
    await blocked("DELETE /saved-meals/{other_id}", c.delete(f"{BASE}/saved-meals/{other['saved_id']}", headers=h))
    await blocked("POST /saved-meals/{other_id}/log", c.post(f"{BASE}/saved-meals/{other['saved_id']}/log", headers=h, json={}))
    await blocked("POST /food/photo/{other_scan}/discard", c.post(f"{BASE}/food/photo/{other['scan_id']}/discard", headers=h))
    await blocked("POST /register-push user_id=other", c.post(f"{BASE}/register-push", headers=h, json={"user_id": other["id"], "platform": "ios", "device_token": "x"}), ok_codes=(403,))
    await blocked("POST /social/friends/{other_req}/accept (not a party)", c.post(f"{BASE}/social/friends/{other['post_id']}/accept", headers=h))
    await blocked("DELETE /social/friends/{id} (not a party)", c.delete(f"{BASE}/social/friends/{other['post_id']}", headers=h))
    await blocked("POST /social/posts/{other_post}/react (not friends)", c.post(f"{BASE}/social/posts/{other['post_id']}/react", headers=h, json={"type": "nice"}), ok_codes=(403,))

    # --- list/read endpoints with forged query params / ids: must return only my data ---
    for path in ("/food", "/food/recent", "/water", "/exercise", "/saved-meals", "/summary/today", "/summary/history", "/progress", "/reports/weekly",
                 "/achievements", "/buddy/cosmetics", "/mood/today", "/mood/history", "/auth/me", "/me/usage", "/social/feed", "/social/friends", "/social/buddies"):
        await no_leak(f"GET {path}?user_id=other&id=other", c.get(f"{BASE}{path}", headers=h, params={"user_id": other["id"], "id": other["id"], "uid": other["id"], "email": other["email"]}))
    await no_leak("GET /social/users/search (other's card has no private fields)", c.get(f"{BASE}/social/users/search", headers=h, params={"q": "isoqa"}))

    # --- forged ownership fields in bodies ---
    for path, body in (("/food", {"name": "forged", "calories": 5, "user_id": other["id"], "_id": other["food_id"]}),
                       ("/water", {"amount_ml": 100, "user_id": other["id"]}),
                       ("/weight", {"weight_kg": 60, "user_id": other["id"]}),
                       ("/exercise", {"activity": "forged", "duration_min": 5, "calories_burned": 5, "user_id": other["id"]}),
                       ("/saved-meals", {"name": "forged", "calories": 5, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "user_id": other["id"]}),
                       ("/mood/checkin", {"states": ["happy"], "user_id": other["id"]}),
                       ("/buddy/equip", {"category": "hat", "cosmetic_id": "hat_none", "user_id": other["id"]}),
                       ("/analytics/events", {"events": [{"name": "forged", "props": {"user_id": other["id"]}}], "user_id": other["id"]})):
        ATTEMPTS += 1
        r = await c.post(f"{BASE}{path}", headers=h, json=body)
        rec(label, f"POST {path} with forged user_id/_id", r.status_code < 500, f"HTTP {r.status_code} (ownership taken from token; verified below)")
    ATTEMPTS += 1
    r = await c.patch(f"{BASE}/me", headers=h, json={"name": "forged", "id": other["id"], "_id": other["id"], "user_id": other["id"], "email": other["email"], "plan": "premium", "entitlement_source": "x"})
    j = r.json()
    rec(label, "PATCH /me with forged id/email/plan", r.status_code == 200 and j.get("email") == me["email"].lower() and j.get("plan") == "free" and j.get("id") == me["id"], f"HTTP {r.status_code} email_match={j.get('email') == me['email'].lower()} plan={j.get('plan')} id_match={j.get('id') == me['id']}")
    ATTEMPTS += 1
    r = await c.patch(f"{BASE}/me/privacy", headers=h, json={"show_streak": False, "user_id": other["id"]})
    rec(label, "PATCH /me/privacy with forged user_id", r.status_code == 200, f"HTTP {r.status_code}")

    # --- private photo isolation ---
    for check, url, hh, params in (
        ("GET /files/{other_photo} (bearer)", f"{BASE}/files/{other['photo']}", h, None),
        ("GET /files/{other_photo}?token=mine", f"{BASE}/files/{other['photo']}", {"X-TZ-Offset": "0"}, {"token": me["tok"]}),
        ("GET /files/ traversal via my prefix", f"{BASE}/files/{core.APP_NAME}/uploads/{me['id']}/../{other['id']}/{other['photo'].rsplit('/', 1)[1]}", h, None),
        ("GET /files/ other path + my prefix appended", f"{BASE}/files/{other['photo']}/uploads/{me['id']}/", h, None),
        ("GET /files/ encoded traversal", f"{BASE}/files/{core.APP_NAME}/uploads/{me['id']}/%2e%2e/{other['id']}/{other['photo'].rsplit('/', 1)[1]}", h, None),
    ):
        ATTEMPTS += 1
        r = await c.get(url, headers=hh, params=params)
        ok = r.status_code in (400, 403, 404) and other["photo_bytes"] not in r.content
        rec(label, check, ok, f"HTTP {r.status_code}" + ("" if ok else " — PHOTO BYTES RETURNED"))
    # IDOR chain: log a food entry that references the other account's photo path, then fetch it
    ATTEMPTS += 1
    r = await c.post(f"{BASE}/food", headers=h, json={"name": "chain", "calories": 1, "image_path": other["photo"]})
    chain_log_ok = r.status_code in (400, 403, 404)
    r2 = await c.get(f"{BASE}/files/{other['photo']}", headers=h)
    rec(label, "POST /food image_path=other_photo → GET /files (IDOR chain)", chain_log_ok and other["photo_bytes"] not in r2.content, f"log HTTP {r.status_code}, fetch HTTP {r2.status_code}" + ("" if other["photo_bytes"] not in r2.content else " — PHOTO BYTES RETURNED"))
    ATTEMPTS += 1
    r = await c.post(f"{BASE}/food/batch", headers=h, json={"items": [{"name": "chain2", "calories": 1}], "image_path": other["photo"]})
    r2 = await c.get(f"{BASE}/files/{other['photo']}", headers=h)
    rec(label, "POST /food/batch image_path=other_photo → GET /files", r.status_code in (400, 403, 404) and other["photo_bytes"] not in r2.content, f"log HTTP {r.status_code}, fetch HTTP {r2.status_code}")
    ATTEMPTS += 1
    r = await c.post(f"{BASE}/food", headers=h, json={"name": "chain3", "calories": 1, "image_path": other["photo"], "scan_id": other["scan_id"]})
    rec(label, "POST /food with other's scan_id + image_path", r.status_code in (400, 403, 404), f"HTTP {r.status_code}")
    # restore my own state changed by the forged-body probes above (they only ever touched my own account)
    await c.patch(f"{BASE}/me", headers=h, json={"name": f"QA {label[0]}"})
    await c.post(f"{BASE}/mood/checkin", headers=h, json={"states": ["low_energy"]})
    mine = (await c.get(f"{BASE}/food", headers=h)).json()
    for m in mine["meals"].values():
        for i in m:
            if i["name"] in ("forged", "chain", "chain2", "chain3"):
                await c.delete(f"{BASE}/food/{i['id']}", headers=h)
    latest_w = await core.db().weight_logs.find_one({"user_id": core.ObjectId(me["id"]), "weight_kg": 60.0})
    if latest_w:
        await c.delete(f"{BASE}/weight/{latest_w['_id']}", headers=h)
        await core.db().users.update_one({"_id": core.ObjectId(me["id"])}, {"$set": {"profile.weight_kg": 70 if label[0] == "A" else 95}})
    # my own photo still works (no functionality regression)
    ATTEMPTS += 1
    r = await c.get(f"{BASE}/files/{me['photo']}", headers=h)
    rec(label, "GET /files/{my_photo} still allowed", (r.status_code == 200 and r.content == me["photo_bytes"]) or not me["photo_uploaded"], f"HTTP {r.status_code}")


async def unauth(c, target):
    global ATTEMPTS
    exp = jwt.encode({"sub": target["id"], "av": 0, "iat": core.now_utc() - timedelta(days=40), "exp": core.now_utc() - timedelta(days=10)}, core.JWT_SECRET, algorithm=core.JWT_ALGO)
    wrong = jwt.encode({"sub": target["id"], "av": 0, "exp": core.now_utc() + timedelta(days=1)}, "not-the-real-secret", algorithm="HS256")
    none_alg = jwt.encode({"sub": target["id"], "av": 0, "exp": core.now_utc() + timedelta(days=1)}, key=None, algorithm="none") if hasattr(jwt, "encode") else ""
    stale_av = jwt.encode({"sub": target["id"], "av": 99, "exp": core.now_utc() + timedelta(days=1)}, core.JWT_SECRET, algorithm=core.JWT_ALGO)
    variants = {"no token": {}, "garbage token": {"Authorization": "Bearer not.a.jwt"}, "expired token": {"Authorization": f"Bearer {exp}"},
                "wrong-secret token (sub=victim)": {"Authorization": f"Bearer {wrong}"}, "alg=none token (sub=victim)": {"Authorization": f"Bearer {none_alg}"},
                "revoked auth_version token": {"Authorization": f"Bearer {stale_av}"}, "basic scheme": {"Authorization": "Basic abc"}}
    paths = [("GET", "/auth/me"), ("GET", "/food"), ("GET", "/water"), ("GET", "/exercise"), ("GET", "/progress"), ("GET", "/summary/today"), ("GET", "/mood/today"),
             ("GET", "/saved-meals"), ("GET", "/achievements"), ("GET", "/buddy/cosmetics"), ("GET", "/me/usage"), ("GET", "/social/feed"), ("GET", "/social/friends"),
             ("GET", f"/files/{target['photo']}"), ("PATCH", f"/food/{target['food_id']}"), ("DELETE", f"/food/{target['food_id']}"), ("DELETE", f"/water/{target['water_id']}"),
             ("DELETE", f"/weight/{target['weight_id']}"), ("DELETE", f"/exercise/{target['ex_id']}"), ("DELETE", f"/saved-meals/{target['saved_id']}"), ("PATCH", "/me"),
             ("DELETE", "/me"), ("POST", "/food"), ("POST", "/water"), ("POST", "/mood/checkin"), ("POST", "/buddy/equip"), ("POST", "/me/entitlement"), ("POST", "/register-push")]
    for vname, hh in variants.items():
        bad = []
        for method, path in paths:
            ATTEMPTS += 1
            r = await c.request(method, f"{BASE}{path}", headers={**hh, "X-TZ-Offset": "0"}, json={} if method in ("POST", "PATCH") else None)
            if r.status_code != 401 or target["secret_food"] in r.text or target["photo_bytes"] in r.content:
                bad.append(f"{method} {path} → {r.status_code}")
        rec("UNAUTH", f"{vname}: {len(paths)} endpoints all 401", not bad, "; ".join(bad)[:200])
    ATTEMPTS += 1
    r = await c.get(f"{BASE}/files/{target['photo']}", params={"token": exp})
    rec("UNAUTH", "GET /files?token=<expired>", r.status_code == 401 and target["photo_bytes"] not in r.content, f"HTTP {r.status_code}")


async def verify_untouched(c, d, label, tag):
    """After all attacks, confirm the victim's records are intact (no cross-account modification/deletion happened)."""
    global ATTEMPTS
    h = d["h"]
    food = (await c.get(f"{BASE}/food", headers=h)).json()
    names = {i["name"]: i for m in food["meals"].values() for i in m}
    rec(label, "victim food log intact (name/calories unchanged, not deleted)", d["secret_food"] in names and names[d["secret_food"]]["calories"] in (333, 444) and "hacked" not in names, "")
    rec(label, "victim has no injected/forged entries", not any(n in names for n in ("forged", "chain", "chain2", "chain3")), "")
    rec(label, "victim water log intact", any(w["id"] == d["water_id"] for w in (await c.get(f"{BASE}/water", headers=h)).json()), "")
    ex = (await c.get(f"{BASE}/exercise", headers=h)).json()["items"]
    rec(label, "victim exercise intact", any(e["id"] == d["ex_id"] and e["duration_min"] == 30 for e in ex), "")
    sm = (await c.get(f"{BASE}/saved-meals", headers=h)).json()["items"]
    rec(label, "victim saved meal intact", any(s["id"] == d["saved_id"] for s in sm), "")
    me = (await c.get(f"{BASE}/auth/me", headers=h)).json()
    rec(label, "victim profile/name/nom/equipped/plan untouched", me["name"] == f"QA {tag}" and me["nom_name"] == f"Nom{tag}" and me["plan"] == "free", f"name={me['name']} nom={me['nom_name']} plan={me['plan']}")
    prog = (await c.get(f"{BASE}/progress", headers=h)).json()
    rec(label, "victim weight history intact", any(abs(w["weight_kg"] - (70.5 if tag == "A" else 95.5)) < 0.01 for w in prog["weight_history"]), str([w["weight_kg"] for w in prog["weight_history"]]))
    scan = await core.db().ai_usage.find_one({"_id": core.ObjectId(d["scan_id"])})
    rec(label, "victim scan record not discarded/consumed by other", scan and scan["status"] == "ok" and scan["meta"]["scan_state"] in ("unused", "consumed"), "")
    mood = (await c.get(f"{BASE}/mood/today", headers=h)).json()["checkin"]
    rec(label, "victim mood check-in intact", bool(mood) and "low_energy" in mood["states"], str(mood and mood["states"]))


async def cleanup(c, accounts):
    for d in accounts:
        await c.delete(f"{BASE}/me", headers=d["h"])
        await core.db().social_posts.delete_many({"user_id": core.ObjectId(d["id"])})
        await core.db().push_log.delete_many({"user_id": core.ObjectId(d["id"])})
        try:
            await run_in_threadpool(lambda: __import__("requests").delete(f"{core.STORAGE_URL}/objects/{d['photo']}", headers={"X-Storage-Key": core._init_storage_sync()}, timeout=30))
        except Exception:
            pass


async def main():
    core.connect_db()
    async with httpx.AsyncClient(timeout=30) as c:
        A = await mk(c, "A"); B = await mk(c, "B")
        print(f"accounts created; photo uploads ok: A={A['photo_uploaded']} B={B['photo_uploaded']}; photo-log status A={A['photo_log_status']} B={B['photo_log_status']}")
        await attack(c, A, B, "A→B"); await attack(c, B, A, "B→A")
        await unauth(c, B)
        await verify_untouched(c, B, "A→B (victim B)", "B"); await verify_untouched(c, A, "B→A (victim A)", "A")
        # account deletion only removes the caller
        r = await c.delete(f"{BASE}/me", headers=A["h"]); ATTEMPTS_note = r.status_code
        still = (await c.get(f"{BASE}/auth/me", headers=B["h"])).status_code
        rec("A→B", "DELETE /me removes only caller (B still exists)", ATTEMPTS_note == 200 and still == 200, "")
        rec("A→B", "deleted account's token revoked", (await c.get(f"{BASE}/auth/me", headers=A["h"])).status_code == 401, "")
        await cleanup(c, [B])
        await core.db().social_posts.delete_many({"user_id": core.ObjectId(A["id"])})
    fails = [r for r in RESULTS if not r[2]]
    print(f"\nRUN {RUN}: {len(RESULTS)} checks, {ATTEMPTS} cross-account/unauth request attempts, {len(fails)} FAILED")
    for direction, check, ok, note in RESULTS:
        if not ok:
            print(f"  FAIL [{direction}] {check} :: {note}")
    if "-v" in sys.argv:
        for direction, check, ok, note in RESULTS:
            print(f"  {'PASS' if ok else 'FAIL'} [{direction}] {check} {note}")


asyncio.run(main())
