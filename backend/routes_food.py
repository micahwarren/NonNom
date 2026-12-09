"""Food logging: CRUD, AI photo analysis, natural-language parsing, database search, barcode lookup."""
import asyncio
import base64
import io
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
import uuid
from datetime import date, datetime
from typing import Literal, Optional

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from core import ApiModel
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from core import (db, current_user, tz_dep, oid, now_utc, local_today, day_bounds, infer_meal, to_local_day, parse_day,
                  ai_gate, ai_record, ai_json, ai_usage_today, put_object_sync, get_object_sync, owns_upload_path, APP_NAME, USDA_API_KEY, MEALS, logger)
from nutrition import touch_streak, check_achievements
from buddy_reactions import react_to_log
from scan_credits import claim_photo_scan, complete_scan_claim, discard_photo_scan

router = APIRouter()
Meal = Literal["breakfast", "lunch", "dinner", "snacks"]
UA = {"User-Agent": "NomNom/1.0 (nutrition buddy app)"}


class IngredientIn(ApiModel):
    """One food inside an AI-logged meal. Nutrition is per single serving; `quantity` is how many servings."""
    name: str = Field(min_length=1, max_length=80)
    serving_label: str = Field(default="1 serving", max_length=60)
    calories: float = Field(ge=0, le=20000)
    protein_g: float = Field(ge=0, le=2000)
    carbs_g: float = Field(ge=0, le=2000)
    fat_g: float = Field(ge=0, le=2000)
    quantity: float = Field(default=1, gt=0, le=100)


def _ingredient_totals(ings: list[dict]) -> dict:
    tot = {k: 0.0 for k in ("calories", "protein_g", "carbs_g", "fat_g")}
    for i in ings:
        q = i.get("quantity") or 1
        for k in tot:
            tot[k] += float(i.get(k) or 0) * q
    return {"calories": round(tot["calories"]), "protein_g": round(tot["protein_g"], 1), "carbs_g": round(tot["carbs_g"], 1), "fat_g": round(tot["fat_g"], 1)}


def _meal_title(title: Optional[str], ings: list[dict]) -> str:
    t = (title or "").strip()
    if t:
        return t[:120]
    names = [i["name"] for i in ings]
    if len(names) == 1:
        return names[0][:120]
    return (", ".join(names[:-1]) + " & " + names[-1])[:120]


class FoodIn(ApiModel):
    name: str = Field(min_length=1, max_length=120)
    calories: float = Field(ge=0, le=10000)
    protein_g: float = Field(default=0, ge=0, le=1000)
    carbs_g: float = Field(default=0, ge=0, le=1500)
    fat_g: float = Field(default=0, ge=0, le=1000)
    fiber_g: Optional[float] = None
    sugar_g: Optional[float] = None
    sodium_mg: Optional[float] = None
    brand: Optional[str] = None
    serving_label: Optional[str] = Field(default=None, max_length=80)
    quantity: float = Field(default=1, gt=0, le=100)
    meal: Optional[Meal] = None
    source: Literal["manual", "photo", "barcode", "search", "describe", "saved"] = "manual"
    data_source: Literal["database", "ai_estimate", "user"] = "user"
    barcode: Optional[str] = None
    provider: Optional[str] = None
    provider_id: Optional[str] = None
    image_path: Optional[str] = None
    logged_date: Optional[str] = None  # YYYY-MM-DD, defaults to today
    scan_id: Optional[str] = None


class FoodBatchIn(ApiModel):
    items: list[FoodIn] = Field(min_length=1, max_length=30)
    meal: Optional[Meal] = None
    image_path: Optional[str] = None
    scan_id: Optional[str] = None
    # group=True (AI photo/describe flows): log ONE meal entry whose `ingredients` are the items, instead of one entry per item.
    group: bool = False
    title: Optional[str] = Field(default=None, max_length=120)


class ScanUsageOut(BaseModel):
    used: int
    limit: Optional[int] = None


class DiscardScanOut(BaseModel):
    scan_id: str
    refunded: bool
    already_refunded: bool
    usage: ScanUsageOut


class FoodPatch(ApiModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    calories: Optional[float] = Field(default=None, ge=0, le=10000)
    protein_g: Optional[float] = Field(default=None, ge=0)
    carbs_g: Optional[float] = Field(default=None, ge=0)
    fat_g: Optional[float] = Field(default=None, ge=0)
    serving_label: Optional[str] = None
    quantity: Optional[float] = Field(default=None, gt=0, le=100)
    meal: Optional[Meal] = None
    # For grouped AI meals: replaces the ingredient list; totals are recomputed from it (explicit macro fields are ignored).
    ingredients: Optional[list[IngredientIn]] = Field(default=None, min_length=1, max_length=30)


class PhotoIn(ApiModel):
    image_base64: str


class DescribeIn(ApiModel):
    text: str = Field(min_length=3, max_length=1000)


def food_out(d: dict, tz: int = 0) -> dict:
    logged = d["logged_at"]
    meal = d.get("meal")
    if meal not in MEALS:
        h = (logged.hour - tz // 60) % 24 if isinstance(logged, datetime) else 12
        meal = "breakfast" if h < 10.5 else "lunch" if h < 14.5 else "dinner" if h < 20 else "snacks"
    return {
        "id": str(d["_id"]), "name": d["name"], "brand": d.get("brand"), "meal": meal,
        "serving_label": d.get("serving_label") or "1 serving", "quantity": d.get("quantity", 1),
        "calories": round(d.get("calories", 0)), "protein_g": round(d.get("protein_g", 0), 1),
        "carbs_g": round(d.get("carbs_g", 0), 1), "fat_g": round(d.get("fat_g", 0), 1),
        "fiber_g": d.get("fiber_g"), "sugar_g": d.get("sugar_g"), "sodium_mg": d.get("sodium_mg"),
        "source": d.get("source", "manual"), "data_source": d.get("data_source", "user"), "user_corrected": bool(d.get("user_corrected")),
        "image_path": d.get("image_path"), "barcode": d.get("barcode"), "ingredients": d.get("ingredients"), "scan_id": d.get("scan_id"),
        "logged_at": logged.isoformat() if isinstance(logged, datetime) else logged,
    }


def _logged_at_for(logged_date: Optional[str], tz: int) -> datetime:
    if not logged_date:
        return now_utc()
    day = parse_day(logged_date, tz)
    if day > local_today(tz):
        raise HTTPException(400, "You can't log food for a future day.")
    if day == local_today(tz):
        return now_utc()
    start, _ = day_bounds(day, tz)
    return start.replace(hour=(start.hour + 12) % 24)


def _doc_from(item: FoodIn, user, tz: int, meal_override: Optional[str] = None, image_path: Optional[str] = None) -> dict:
    path = image_path or item.image_path
    if path and not owns_upload_path(path, user["_id"]):
        # A log may only reference a photo in the caller's own upload folder; otherwise /files could serve another account's image.
        raise HTTPException(403, "That photo doesn't belong to your account")
    d = item.model_dump(exclude={"logged_date"})
    d.update({
        "user_id": user["_id"], "meal": meal_override or item.meal or infer_meal(tz),
        "logged_at": _logged_at_for(item.logged_date, tz), "health_score": 5,
        "image_path": path,
    })
    return d


async def _after_log(user, tz):
    await touch_streak(user, tz)
    return await check_achievements(user, tz)


# --- CRUD ------------------------------------------------------------------------
@router.get("/food")
async def food_for_day(date_: Optional[str] = Query(default=None, alias="date"), user=Depends(current_user), tz: int = Depends(tz_dep)):
    day = parse_day(date_, tz)
    start, end = day_bounds(day, tz)
    logs = await db().food_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}).sort("logged_at", 1).to_list(300)
    items = [food_out(l, tz) for l in logs]
    meals = {m: [i for i in items if i["meal"] == m] for m in MEALS}
    totals = {k: round(sum(i[k] for i in items), 1) for k in ("calories", "protein_g", "carbs_g", "fat_g")}
    totals["calories"] = int(totals["calories"])
    return {"date": day.isoformat(), "meals": meals, "totals": totals, "count": len(items)}


@router.post("/food", status_code=201)
@react_to_log("food")
async def log_food(body: FoodIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    d = _doc_from(body, user, tz)
    claim = await claim_photo_scan(user, body.scan_id, body.image_path)
    if claim:
        d["scan_id"] = str(claim["id"])
    try:
        r = await db().food_logs.insert_one(d)
    except Exception:
        await complete_scan_claim(claim, False)
        raise
    await complete_scan_claim(claim, True)
    d["_id"] = r.inserted_id
    unlocked = await _after_log(user, tz)
    return {**food_out(d, tz), "unlocked": unlocked}


@router.post("/food/suggestion", status_code=201)
@react_to_log("food")
async def log_suggestion(body: FoodIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    """Logs a "What should I eat?" idea. This — not generating or refreshing ideas — is what the free
    meal-recommendation allowance counts; the gate is server-side and Premium is unlimited."""
    await ai_gate(user, "meal_recommendation", tz)
    d = _doc_from(body, user, tz)
    d.update(source="describe", data_source="ai_estimate", scan_id=None, image_path=None)
    try:
        r = await db().food_logs.insert_one(d)
    except Exception:
        await ai_record(user, "meal_recommendation", "error", {"name": body.name[:80]})
        raise
    await ai_record(user, "meal_recommendation", "ok", {"name": body.name[:80]})
    d["_id"] = r.inserted_id
    unlocked = await _after_log(user, tz)
    return {**food_out(d, tz), "unlocked": unlocked}


@router.post("/food/batch", status_code=201)
@react_to_log("food")
async def log_food_batch(body: FoodBatchIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    if body.group:
        return await _log_grouped_meal(body, user, tz)
    docs = [_doc_from(i, user, tz, body.meal, body.image_path) for i in body.items]
    ids = {d["scan_id"] for d in docs if d.get("scan_id")}
    if body.scan_id:
        ids.add(body.scan_id)
    if len(ids) > 1:
        raise HTTPException(400, "Log one photo scan at a time")
    paths = {d["image_path"] for d in docs if d.get("image_path")}
    if len(paths) > 1:
        raise HTTPException(400, "Log one photo image at a time")
    claim = await claim_photo_scan(user, next(iter(ids), None), next(iter(paths), None))
    if claim:
        for doc in docs:
            doc["scan_id"] = str(claim["id"])
    try:
        r = await db().food_logs.insert_many(docs)
    except Exception:
        await complete_scan_claim(claim, False)
        raise
    await complete_scan_claim(claim, True)
    for d, _id in zip(docs, r.inserted_ids):
        d["_id"] = _id
    unlocked = await _after_log(user, tz)
    return {"items": [food_out(d, tz) for d in docs], "unlocked": unlocked}


async def _log_grouped_meal(body: FoodBatchIn, user, tz: int) -> dict:
    """One log entry for the whole AI-detected meal; the detected foods live in `ingredients` (per-serving values × quantity)."""
    first = body.items[0]
    ings = []
    for i in body.items:
        q = i.quantity or 1
        # Batch items arrive with nutrition already multiplied by quantity → store per-serving values so later qty edits scale cleanly.
        ings.append({"name": i.name[:80], "serving_label": (i.serving_label or "1 serving")[:60], "quantity": q,
                     "calories": round(i.calories / q, 1), "protein_g": round(i.protein_g / q, 1), "carbs_g": round(i.carbs_g / q, 1), "fat_g": round(i.fat_g / q, 1)})
    head = FoodIn(name=_meal_title(body.title, ings), calories=0, serving_label=f"{len(ings)} ingredient{'s' if len(ings) != 1 else ''}", quantity=1,
                  meal=body.meal or first.meal, source=first.source, data_source=first.data_source, image_path=body.image_path or first.image_path,
                  logged_date=first.logged_date, scan_id=body.scan_id or first.scan_id)
    d = _doc_from(head, user, tz, body.meal, body.image_path)
    d.update(_ingredient_totals(ings))
    d["ingredients"] = ings
    claim = await claim_photo_scan(user, head.scan_id, d.get("image_path"))
    if claim:
        d["scan_id"] = str(claim["id"])
    try:
        r = await db().food_logs.insert_one(d)
    except Exception:
        await complete_scan_claim(claim, False)
        raise
    await complete_scan_claim(claim, True)
    d["_id"] = r.inserted_id
    unlocked = await _after_log(user, tz)
    return {"items": [food_out(d, tz)], "unlocked": unlocked}


@router.patch("/food/{log_id}")
@react_to_log("food")
async def edit_food(log_id: str, body: FoodPatch, user=Depends(current_user), tz: int = Depends(tz_dep)):
    _id = oid(log_id, "log id")
    existing = await db().food_logs.find_one({"_id": _id, "user_id": user["_id"]})
    if not existing:
        raise HTTPException(404, "Entry not found")
    updates = body.model_dump(exclude_none=True)
    if "ingredients" in updates:
        # Grouped AI meal: the ingredient list is the source of truth; totals derive from it.
        ings = updates.pop("ingredients")
        for k in ("calories", "protein_g", "carbs_g", "fat_g", "quantity"):
            updates.pop(k, None)
        updates.update(_ingredient_totals(ings), ingredients=ings, user_corrected=True, corrected_at=now_utc(),
                       serving_label=f"{len(ings)} ingredient{'s' if len(ings) != 1 else ''}")
        await db().food_logs.update_one({"_id": _id}, {"$set": updates})
        return food_out(await db().food_logs.find_one({"_id": _id}), tz)
    # Changing quantity scales macros proportionally when macros aren't explicitly provided
    if "quantity" in updates and not any(k in updates for k in ("calories", "protein_g", "carbs_g", "fat_g")):
        old_q = existing.get("quantity") or 1
        f = updates["quantity"] / old_q
        for k in ("calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "sodium_mg"):
            if existing.get(k) is not None:
                updates[k] = round(existing[k] * f, 1)
    # Explicit nutrition edits are the user's correction: record it so no AI re-analysis ever overwrites these values.
    if any(k in updates for k in ("calories", "protein_g", "carbs_g", "fat_g")):
        updates["user_corrected"] = True
        updates["corrected_at"] = now_utc()
        if existing.get("data_source") == "ai_estimate":
            updates["data_source"] = "user"
    if updates:
        await db().food_logs.update_one({"_id": _id}, {"$set": updates})
    return food_out(await db().food_logs.find_one({"_id": _id}), tz)


@router.post("/food/{log_id}/duplicate", status_code=201)
@react_to_log("food")
async def duplicate_food(log_id: str, meal: Optional[Meal] = None, user=Depends(current_user), tz: int = Depends(tz_dep)):
    existing = await db().food_logs.find_one({"_id": oid(log_id, "log id"), "user_id": user["_id"]})
    if not existing:
        raise HTTPException(404, "Entry not found")
    d = {k: v for k, v in existing.items() if k != "_id"}
    d.update(logged_at=now_utc(), meal=meal or infer_meal(tz))
    r = await db().food_logs.insert_one(d)
    d["_id"] = r.inserted_id
    unlocked = await _after_log(user, tz)
    return {**food_out(d, tz), "unlocked": unlocked}


@router.delete("/food/{log_id}")
@react_to_log("food")
async def delete_food(log_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    r = await db().food_logs.delete_one({"_id": oid(log_id, "log id"), "user_id": user["_id"]})
    if r.deleted_count == 0:
        raise HTTPException(404, "Entry not found")
    return {"deleted": True}


@router.get("/food/recent")
async def recent_foods(user=Depends(current_user), tz: int = Depends(tz_dep)):
    """Distinct recently logged foods for quick re-logging."""
    logs = await db().food_logs.find({"user_id": user["_id"]}).sort("logged_at", -1).to_list(120)
    seen, out = set(), []
    for l in logs:
        key = l["name"].strip().lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(food_out(l, tz))
        if len(out) >= 20:
            break
    return out


# --- AI: photo analysis (estimate only, confirm before logging) -------------------
PHOTO_SYSTEM = (
    "You are a nutrition assistant. Identify each distinct food in the image and estimate a typical portion. "
    "Respond ONLY with JSON: {\"title\": str (short name for the whole meal, max 5 words, e.g. 'Chicken burrito bowl'), "
    "\"items\": [{\"name\": str, \"serving_label\": str (e.g. '6 oz', '1 cup'), "
    "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number}], \"confidence\": \"low\"|\"medium\"|\"high\"}. "
    "If the image has no food, return {\"title\": \"\", \"items\": [], \"confidence\": \"low\"}."
)


def _downscale_jpeg(data: bytes, max_px: int) -> bytes:
    try:
        from PIL import Image, ImageOps
        im = Image.open(io.BytesIO(data))
        im = ImageOps.exif_transpose(im)
        if max(im.size) <= max_px and (im.format or "").upper() == "JPEG":
            return data
        im.thumbnail((max_px, max_px))
        out = io.BytesIO()
        im.convert("RGB").save(out, "JPEG", quality=82, optimize=True)
        return out.getvalue()
    except Exception:  # noqa: BLE001 — unknown format: let the model try the original bytes
        return data


async def _analyze_with_upload(user, raw: str, upload):
    """Run the vision model and the storage upload concurrently; a model failure records the error and raises 503."""
    model_task = asyncio.create_task(ai_json(PHOTO_SYSTEM, "Identify the foods and estimate nutrition as JSON only.", image_b64=raw))
    upload_task = asyncio.create_task(upload())
    try:
        parsed = await model_task
    except Exception as e:  # noqa: BLE001
        logger.exception("photo analysis failed")
        await ai_record(user, "meal_photo_scan", "error", {"error": str(e)[:200]})
        upload_task.cancel()
        raise HTTPException(503, "Buddy couldn't recognize this meal. Try another photo or enter it manually.")
    return parsed, await upload_task


def _title_of(parsed) -> str:
    return str(parsed.get("title") or "").strip()[:120] if isinstance(parsed, dict) else ""


@router.post("/food/photo/analyze")
async def analyze_photo(body: PhotoIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    await ai_gate(user, "meal_photo_scan", tz)
    raw = body.image_base64.split(",", 1)[1] if body.image_base64.startswith("data:") else body.image_base64
    try:
        image_bytes = base64.b64decode(raw)
    except Exception:
        raise HTTPException(400, "Invalid image data")
    # Older clients may still send full-resolution shots: cap at 1280 px so the model gets fewer image tokens (faster,
    # equally accurate for plate recognition) and storage stays small.
    image_bytes = await run_in_threadpool(_downscale_jpeg, image_bytes, 1280)
    raw = base64.b64encode(image_bytes).decode()
    image_path = f"{APP_NAME}/uploads/{user['_id']}/{uuid.uuid4()}.jpg"

    async def upload():
        try:
            await run_in_threadpool(put_object_sync, image_path, image_bytes, "image/jpeg")
            return image_path
        except Exception as e:  # noqa: BLE001
            logger.warning(f"Image upload failed (continuing): {e}")
            return None

    # Storage upload and model call run concurrently — the upload used to add its full latency after the model.
    parsed, image_path = await _analyze_with_upload(user, raw, upload)
    items = _clean_items(parsed.get("items", []))
    scan_id = await ai_record(user, "meal_photo_scan", "ok", {"items": len(items), "image_path": image_path, "refundable": True, "scan_state": "unused"})
    return {"scan_id": scan_id, "title": _title_of(parsed), "items": items, "confidence": parsed.get("confidence", "medium"), "image_path": image_path,
            "suggested_meal": infer_meal(tz), "data_source": "ai_estimate"}


@router.post("/food/photo/{scan_id}/discard", response_model=DiscardScanOut)
async def discard_scan(scan_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    restored = await discard_photo_scan(user, scan_id)
    usage = await ai_usage_today(user, tz)
    return DiscardScanOut(scan_id=scan_id, refunded=True, already_refunded=not restored, usage=ScanUsageOut(**usage["meal_photo_scan"]))


DESCRIBE_SYSTEM = (
    "You convert a plain-English description of a meal into structured food items with typical nutrition estimates. "
    "Respond ONLY with JSON: {\"title\": str (short name for the whole meal, max 5 words), \"items\": [{\"name\": str, \"serving_label\": str (quantity + unit, e.g. '2 eggs', '1 slice'), "
    "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number}]}. Keep names short."
)


@router.post("/food/describe")
async def describe_meal(body: DescribeIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    await ai_gate(user, "natural_language_parse", tz)
    try:
        parsed = await ai_json(DESCRIBE_SYSTEM, body.text, model="gpt-5.4-mini")
    except Exception as e:
        logger.exception("describe failed")
        await ai_record(user, "natural_language_parse", "error", {"error": str(e)[:200]})
        raise HTTPException(503, "Buddy couldn't understand that. Try rephrasing or add items manually.")
    items = _clean_items(parsed.get("items", []) if isinstance(parsed, dict) else parsed)
    await ai_record(user, "natural_language_parse", "ok", {"items": len(items)})
    return {"title": _title_of(parsed), "items": items, "suggested_meal": infer_meal(tz), "data_source": "ai_estimate"}


# --- AI: conversational correction of an estimate ("no, that's mac and cheese, not eggs") ------------------------------
# Corrections never consume the free AI-log pool; they are capped per photo scan (and per day for text-only flows) instead.
REFINE_SYSTEM = (
    "You are a nutrition assistant who previously estimated the foods in a user's meal. The user is now correcting you in "
    "plain English. Apply ONLY what the correction says: rename or replace misidentified foods, remove foods the user says "
    "aren't there, add foods they mention, and adjust portions if they say so. Re-estimate calories and macros for every item "
    "you changed (per single serving); keep items the user did not mention exactly as given. If a photo is attached, use it "
    "to judge portions of the corrected foods. Respond ONLY with JSON: {\"title\": str (short name for the whole meal, max 5 words), "
    "\"items\": [{\"name\": str, \"serving_label\": str, "
    "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number}], "
    "\"note\": str (one friendly sentence, max 110 characters, confirming what you changed)}."
)
REFINES_PER_SCAN = 5
REFINES_PER_DAY = 12


class RefineIn(ApiModel):
    text: str = Field(min_length=3, max_length=500)
    items: list[IngredientIn] = Field(max_length=20)
    scan_id: Optional[str] = None


@router.post("/food/ai/refine")
async def refine_ai_items(body: RefineIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    image_b64 = None
    if body.scan_id:
        scan = await db().ai_usage.find_one({"_id": oid(body.scan_id), "user_id": user["_id"], "type": "meal_photo_scan"})
        if not scan:
            raise HTTPException(404, "Scan not found")
        if int((scan.get("meta") or {}).get("refinements", 0)) >= REFINES_PER_SCAN:
            raise HTTPException(429, f"Nom can take up to {REFINES_PER_SCAN} corrections per photo. Edit the items directly to fine-tune further.")
        image_path = (scan.get("meta") or {}).get("image_path")
        if image_path:
            try:
                image_bytes, _ = await run_in_threadpool(get_object_sync, image_path)
                image_b64 = base64.b64encode(image_bytes).decode()
            except Exception as e:
                logger.warning(f"refine: image fetch failed (continuing text-only): {e}")
    else:
        start, end = day_bounds(local_today(tz), tz)
        used = await db().ai_usage.count_documents({"user_id": user["_id"], "type": "ai_refine", "status": "ok", "created_at": {"$gte": start, "$lt": end}})
        if used >= REFINES_PER_DAY:
            raise HTTPException(429, "Nom has taken a lot of corrections today. Edit the items directly to fine-tune further.")
    current = [{"name": i.name, "serving_label": i.serving_label, "quantity": i.quantity, "calories": i.calories, "protein_g": i.protein_g, "carbs_g": i.carbs_g, "fat_g": i.fat_g} for i in body.items]
    prompt = f"Current estimate (per-serving values; quantity is how many servings):\n{json.dumps(current)}\n\nUser's correction: {body.text.strip()}\n\nReturn the corrected items as JSON only."
    try:
        parsed = await ai_json(REFINE_SYSTEM, prompt, image_b64=image_b64, model="gpt-5.4" if image_b64 else "gpt-5.4-mini")
    except Exception as e:
        logger.exception("refine failed")
        raise HTTPException(503, "Nom couldn't apply that correction. Try rephrasing, or edit the item directly.")
    items = _clean_items(parsed.get("items", []) if isinstance(parsed, dict) else parsed)
    note = str((parsed.get("note") if isinstance(parsed, dict) else "") or "Updated your estimate.")[:140]
    if body.scan_id:
        await db().ai_usage.update_one({"_id": oid(body.scan_id)}, {"$inc": {"meta.refinements": 1}})
    else:
        await ai_record(user, "ai_refine", "ok", {"items": len(items)})
    return {"title": _title_of(parsed), "items": items, "note": note, "data_source": "ai_estimate"}


def _clean_items(raw: list) -> list[dict]:
    out = []
    for it in raw[:20]:
        if not isinstance(it, dict) or not it.get("name"):
            continue
        out.append({
            "name": str(it["name"])[:80], "serving_label": str(it.get("serving_label") or "1 serving")[:60],
            "calories": max(0, int(float(it.get("calories") or 0))),
            "protein_g": max(0.0, round(float(it.get("protein_g") or 0), 1)),
            "carbs_g": max(0.0, round(float(it.get("carbs_g") or 0), 1)),
            "fat_g": max(0.0, round(float(it.get("fat_g") or 0), 1)),
            "quantity": 1, "data_source": "ai_estimate",
        })
    return out


# --- Food database providers (abstracted; swap/add providers here) -----------------
def _age_days(dt) -> int:
    from datetime import timezone as _tz
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_tz.utc)
    return (now_utc() - dt).days


def _num(v, default=0.0):
    try:
        return round(float(v), 1)
    except (TypeError, ValueError):
        return default


def _usda_search_sync(q: str) -> list[dict]:
    last: Exception = RuntimeError("usda")
    for attempt in range(3):  # transient DNS/connection hiccups are common; one retry usually lands
        try:
            r = requests.get("https://api.nal.usda.gov/fdc/v1/foods/search", params={
                "api_key": USDA_API_KEY, "query": q, "pageSize": 15, "dataType": ["Foundation", "SR Legacy", "Branded"]},
                headers=UA, timeout=10)
            r.raise_for_status()
            return r.json().get("foods", [])
        except (requests.ConnectionError, requests.Timeout) as e:
            last = e
            time.sleep(0.4 * (attempt + 1))
    raise last


def _usda_portions_sync(fdc_ids: list[int]) -> dict[int, list[dict]]:
    """Household portions for generic USDA foods (search output has none). Parallel detail GETs, nutrients trimmed."""
    def one(fid):
        try:
            x = requests.get(f"https://api.nal.usda.gov/fdc/v1/food/{fid}", params={"api_key": USDA_API_KEY, "format": "full", "nutrients": "1008"}, headers=UA, timeout=6)
            x.raise_for_status()
            full = x.json()
            return fid, _usda_portions(full, str(full.get("description") or ""))
        except requests.RequestException:
            return fid, None
    with ThreadPoolExecutor(max_workers=8) as ex:
        return {fid: p for fid, p in ex.map(one, fdc_ids)}


async def _usda_search(q: str) -> list[dict]:
    foods = await run_in_threadpool(_usda_search_sync, q)
    generic_ids = [f["fdcId"] for f in foods if f.get("dataType") != "Branded" and f.get("fdcId")]
    portions_by_id: dict[int, list[dict]] = {}
    if generic_ids:
        async for c in db().usda_portions.find({"_id": {"$in": generic_ids}}):
            portions_by_id[c["_id"]] = c["portions"]
        missing = [i for i in generic_ids if i not in portions_by_id]
        if missing:
            fetched = await run_in_threadpool(_usda_portions_sync, missing)
            for fid, portions in fetched.items():
                if portions is None:
                    continue  # transient failure → no cache write, falls back to 100 g this time
                portions_by_id[fid] = portions
                await db().usda_portions.update_one({"_id": fid}, {"$set": {"portions": portions, "cached_at": now_utc()}}, upsert=True)
    out = []
    for f in foods:
        n = {x.get("nutrientId"): x.get("value") for x in f.get("foodNutrients", [])}
        # Foundation foods often publish energy only as Atwater (2048/2047) rather than nutrient 1008.
        kcal = n.get(1008) or n.get(2048) or n.get(2047)
        per100 = {"calories": _num(kcal), "protein_g": _num(n.get(1003)), "carbs_g": _num(n.get(1005)),
                  "fat_g": _num(n.get(1004)), "fiber_g": _num(n.get(1079)), "sugar_g": _num(n.get(2000)), "sodium_mg": _num(n.get(1093))}
        portions = list(portions_by_id.get(f.get("fdcId")) or [])
        default = _default_portion(portions)
        if default:
            serving_g, label = default["grams"], default["label"]
            portions = [default] + [p for p in portions if p is not default]  # default first → editor chips match the result
        else:
            serving_g, label = _usda_serving(f) or (100.0, "100 g")
        name = _real_name(str(f.get("description") or "").title())
        if not name:
            continue
        out.append(_normalize("usda", str(f.get("fdcId")), name, f.get("brandOwner") or f.get("brandName"), label, serving_g, per100, None, portions=portions or None))
    # Generic staples with a real household portion first (raw/whole before dried/powdered/baby food), then generic
    # 100 g entries, then branded products.
    ql = q.lower()
    processed = ("dried", "dehydrated", "powder", "babyfood", "juice", "canned", "frozen", "baby food")
    def rank(i):
        nm = i["name"].lower()
        # Parts of a food ("egg white", "yolk") rank below the whole food unless the user asked for them.
        part = any(w in nm for w in ("white", "yolk", "skin only", "peel")) and not any(w in ql for w in ("white", "yolk", "skin", "peel"))
        return (i["brand"] is not None, i["serving_label"] == "100 g", not nm.startswith(ql[:4]),
                any(w in nm for w in processed), part, "raw" not in nm, i["per_serving"]["calories"] <= 0)
    out.sort(key=rank)
    return out


def _off_serving(p: dict, n: dict) -> tuple[float, str]:
    """Best-effort serving size in grams + label. OFF often has only a free-text `serving_size` ("2 cookies (28g)",
    "1 cup (240 ml)", "1 oz"), or only per-serving nutriments; fall back to 100 g only when nothing is usable."""
    label = (p.get("serving_size") or "").strip()
    g = _num(p.get("serving_quantity"), 0)
    unit = str(p.get("serving_quantity_unit") or "").lower()
    if g and unit in ("oz",):
        g *= 28.35
    if not g and label:
        m = re.search(r"(\d+(?:[.,]\d+)?)\s*(g|gr|grams?|ml|mls?|oz|fl\.? ?oz)\b", label, re.I)
        if m:
            g = float(m.group(1).replace(",", "."))
            if m.group(2).lower().startswith(("oz", "fl")):
                g *= 28.35
    if not g:
        kcal_s, kcal_100 = _num(n.get("energy-kcal_serving"), 0), _num(n.get("energy-kcal_100g"), 0)
        if kcal_s and kcal_100:
            derived = kcal_s / kcal_100 * 100
            if 3 <= derived <= 600:
                g = derived
                label = label or f"1 serving ({int(round(g))} g)"
    if not g or not (1 <= g <= 2000):
        return 100.0, "100 g"
    g = round(g, 1)
    return g, (label or f"{int(round(g))} g")


def _real_name(*cands) -> Optional[str]:
    """First candidate that reads like a product name — OFF sometimes stores the barcode or a placeholder as the name."""
    for c in cands:
        if isinstance(c, str) and len(c.strip()) >= 2 and not re.fullmatch(r"[\d\s\-_.#]+", c.strip()):
            return c.strip()
    return None


def _off_product_to_item(p: dict) -> Optional[dict]:
    n = p.get("nutriments") or {}
    name = _real_name(p.get("product_name"), p.get("product_name_en"), p.get("generic_name"), p.get("abbreviated_product_name"))
    if not name:
        return None
    per100 = {"calories": _num(n.get("energy-kcal_100g")), "protein_g": _num(n.get("proteins_100g")),
              "carbs_g": _num(n.get("carbohydrates_100g")), "fat_g": _num(n.get("fat_100g")),
              "fiber_g": _num(n.get("fiber_100g")), "sugar_g": _num(n.get("sugars_100g")), "sodium_mg": _num((n.get("sodium_100g") or 0) * 1000)}
    serving_g, label = _off_serving(p, n)
    brands = p.get("brands")
    if isinstance(brands, list):
        brands = ", ".join(brands)
    return _normalize("openfoodfacts", str(p.get("code")), name, brands, label, serving_g, per100, p.get("image_front_small_url"), barcode=str(p.get("code") or ""))


OFF_FIELDS = "code,product_name,product_name_en,generic_name,abbreviated_product_name,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments,image_front_small_url"


def _off_search_sync(q: str) -> list[dict]:
    products = []
    try:  # primary: search-a-licious (fast, stable)
        r = requests.get("https://search.openfoodfacts.org/search", params={"q": q, "page_size": 15, "fields": OFF_FIELDS}, headers=UA, timeout=10)
        r.raise_for_status()
        products = r.json().get("hits", [])
    except Exception as e:
        logger.warning(f"OFF search-a-licious failed, falling back: {e}")
        r = requests.get("https://world.openfoodfacts.org/cgi/search.pl", params={
            "search_terms": q, "search_simple": 1, "action": "process", "json": 1, "page_size": 15, "fields": OFF_FIELDS}, headers=UA, timeout=10)
        r.raise_for_status()
        products = r.json().get("products", [])
    return [i for i in (_off_product_to_item(p) for p in products) if i and i["per_100g"]["calories"] > 0]


def _usda_branded_for_upc(code: str) -> Optional[dict]:
    """USDA Branded Foods entry for a UPC/EAN (label name + serving size). Used to fill gaps in Open Food Facts data."""
    if not USDA_API_KEY or USDA_API_KEY == "DEMO_KEY" or not _plausible_barcode(code):
        return None
    for q in dict.fromkeys([code, code.lstrip("0"), code.zfill(13), code.zfill(14)]):
        if len(q) < 6:  # an empty/short GTIN filter would make USDA return an arbitrary product
            continue
        try:
            r = requests.get("https://api.nal.usda.gov/fdc/v1/foods/search", params={"api_key": USDA_API_KEY, "query": f"gtinUpc:{q}", "dataType": ["Branded"], "pageSize": 1}, headers=UA, timeout=8)
            r.raise_for_status()
            f = (r.json().get("foods") or [None])[0]
        except Exception:
            continue
        if f:
            return f
    return None


def _usda_serving(f: dict) -> Optional[tuple[float, str]]:
    if not f.get("servingSize"):
        return None
    g = float(f["servingSize"]); unit = str(f.get("servingSizeUnit") or "g").lower()
    if unit in ("oz",):
        g *= 28.35
    if not (1 <= g <= 2000):
        return None
    house = (f.get("householdServingFullText") or "").strip()
    house = re.sub(r"\bONZ\b", "oz", house, flags=re.I)
    house = re.sub(r"\bGRM\b", "g", house, flags=re.I)
    house = house.lower() if house.isupper() else house
    if house.lower() in ("none", "n/a", "na", "-"):
        house = ""
    has_g = bool(re.search(r"\d\s*(g|oz|ml)\b", house, re.I))
    return round(g, 1), (house if has_g else f"{house} ({int(round(g))} g)" if house else f"{int(round(g))} g")


def _usda_item_for_upc(code: str) -> Optional[dict]:
    """Whole product from USDA Branded when Open Food Facts has never heard of the barcode (common for US store brands)."""
    f = _usda_branded_for_upc(code)
    if not f:
        return None
    n = {x.get("nutrientId"): x.get("value") for x in f.get("foodNutrients", [])}
    per100 = {"calories": _num(n.get(1008)), "protein_g": _num(n.get(1003)), "carbs_g": _num(n.get(1005)),
              "fat_g": _num(n.get(1004)), "fiber_g": _num(n.get(1079)), "sugar_g": _num(n.get(2000)), "sodium_mg": _num(n.get(1093))}
    name = _real_name(str(f.get("description") or "").title())
    if not name or per100["calories"] <= 0 and per100["protein_g"] <= 0 and per100["carbs_g"] <= 0 and per100["fat_g"] <= 0:
        return None
    serving_g, label = _usda_serving(f) or (100.0, "100 g")
    return _normalize("usda", str(f.get("fdcId")), name, f.get("brandOwner") or f.get("brandName"), label, serving_g, per100, None, barcode=code)


def _plausible_barcode(code: str) -> bool:
    return 6 <= len(code) <= 14 and len(set(code)) > 1


def _barcode_variants(code: str) -> list[str]:
    """Scanners report the same label as UPC-A (12), EAN-13 (leading 0) or GTIN-14; try each spelling."""
    out = [code]
    if len(code) == 13 and code.startswith("0"):
        out.append(code[1:])
    if len(code) == 12:
        out.append("0" + code)
    if len(code) == 14 and code.startswith("0"):
        out.append(code[1:]); out.append(code[2:] if code.startswith("00") else code[1:])
    if len(code) == 8:  # EAN-8 / UPC-E are distinct symbologies; OFF indexes both as typed
        out.append(code.zfill(13))
    return list(dict.fromkeys(out))


def _off_barcode_sync(code: str) -> Optional[dict]:
    data = None
    for variant in _barcode_variants(code):
        r = requests.get(f"https://world.openfoodfacts.org/api/v2/product/{variant}", params={"fields": OFF_FIELDS}, headers=UA, timeout=10)
        if r.status_code == 404:
            continue
        r.raise_for_status()
        body = r.json()
        if body.get("status") == 1 and body.get("product"):
            data = body
            break
    if not data:
        return _usda_item_for_upc(code)
    p = data["product"]
    item = _off_product_to_item(p)
    name_missing = item is None and bool(p.get("nutriments"))
    if item is None and not name_missing:
        return None
    if name_missing or item["serving_label"] == "100 g":
        # OFF is missing the name and/or serving → fill from the USDA label database before settling for less.
        f = _usda_branded_for_upc(code)
        if name_missing:
            name = _real_name((f or {}).get("description", "").title()) if f else None
            if not name:
                return None
            item = _off_product_to_item({**p, "product_name": name})
            if item is None:
                return None
            item["brand"] = item["brand"] or ((f or {}).get("brandOwner") or (f or {}).get("brandName") or "").split(",")[0].strip() or None
        serving = _usda_serving(f) if f else None
        if serving and item["serving_label"] == "100 g":
            item = _normalize(item["provider"], item["provider_id"], item["name"], item["brand"], serving[1], serving[0], item["per_100g"], item["image_url"], barcode=item["barcode"])
    return item


def _normalize(provider, pid, name, brand, serving_label, serving_g, per100, image_url, barcode=None, portions=None) -> dict:
    f = serving_g / 100
    per_serving = {k: round(v * f, 1) for k, v in per100.items()}
    per_serving["calories"] = int(round(per_serving["calories"]))
    portions = portions or [{"label": serving_label[:60], "grams": serving_g}]
    return {"provider": provider, "provider_id": pid, "name": name[:100], "brand": (brand or "").split(",")[0].strip() or None,
            "serving_label": serving_label[:60], "serving_g": serving_g, "per_serving": per_serving, "per_100g": per100,
            "portions": portions, "image_url": image_url, "barcode": barcode, "data_source": "database"}


# Household portions (USDA `foodPortions`). Search results only carry per-100 g nutrients, so we batch-fetch details and pick
# the most natural everyday portion as the default ("1 large egg", "1 medium banana", "1 slice") — 100 g is the last resort.
_SKIP_PORTION = ("nlea serving", "racc", "quantity not specified", "guideline amount")
_PORTION_PRIORITY = ("medium", "slice", "piece", "egg", "whole", "breast", "fillet", "patty", "cup", "large", "small", "tbsp", "tablespoon", "oz", "serving")


def _portion_label(p: dict) -> Optional[str]:
    amount = p.get("amount") or 1
    unit = ((p.get("measureUnit") or {}).get("name") or "").strip()
    mod = re.sub(r"\s*\([^)]*\)", "", str(p.get("modifier") or p.get("portionDescription") or "")).strip(" ,")
    if unit.lower() in ("undetermined", ""):
        text = mod
    else:
        text = unit + (f", {mod}" if mod and mod.lower() not in ("whole", "whole without shell") else "")
    text = text.strip(" ,")
    if not text or any(k in text.lower() for k in _SKIP_PORTION):
        return None
    amt = f"{amount:g}"
    # "1 cup, sliced" / "1 large" / "1 egg" — amount + unit in the label mirrors how Branded foods are labelled.
    return f"{amt} {text}"[:60]


def _usda_portions(food: dict, description: str = "") -> list[dict]:
    out, seen = [], set()
    for p in sorted(food.get("foodPortions") or [], key=lambda x: (x.get("sequenceNumber") or 99)):
        g = p.get("gramWeight")
        label = _portion_label(p)
        if not g or float(g) <= 0 or not label or label.lower() in seen:
            continue
        seen.add(label.lower())
        out.append({"label": label, "grams": round(float(g), 1)})
    desc = description.lower()
    # Foundation egg entries are described as "Large" but the portion is just "1 egg" — surface the size in the label.
    if "egg" in desc and out and out[0]["label"].lower() == "1 egg":
        for size in ("jumbo", "extra large", "large", "medium", "small"):
            if size in desc:
                out[0]["label"] = f"1 {size} egg"
                break
    return out[:6]


def _default_portion(portions: list[dict]) -> Optional[dict]:
    if not portions:
        return None
    for key in _PORTION_PRIORITY:
        for p in portions:
            if key in p["label"].lower():
                return p
    return portions[0]


@router.get("/food/search")
async def search_food(q: str = Query(min_length=2, max_length=80), user=Depends(current_user)):
    q = q.strip()
    cached = await db().search_cache.find_one({"q": q.lower()})
    if cached and _age_days(cached["cached_at"]) < 7:
        return {"results": cached["results"], "providers": cached["providers"], "cached": True}
    results, providers = [], []
    if USDA_API_KEY:
        try:
            results += await _usda_search(q)
            providers.append("usda")
        except Exception as e:
            logger.warning("USDA search failed: %s", type(e).__name__)  # never the message: requests echoes the URL incl. api_key
    try:
        off = await run_in_threadpool(_off_search_sync, q)
        providers.append("openfoodfacts")
        results += off[: (8 if results else 15)]
    except Exception as e:
        logger.warning(f"OFF search failed: {e}")
    if not providers:
        raise HTTPException(503, "Food database is unreachable right now. Try again or enter manually.")
    if "usda" in providers or not USDA_API_KEY:  # never pin a USDA outage (OFF-only, 100 g results) into the 7-day cache
        await db().search_cache.update_one({"q": q.lower()}, {"$set": {"results": results, "providers": providers, "cached_at": now_utc()}}, upsert=True)
    return {"results": results, "providers": providers, "cached": False, "usda_enabled": USDA_API_KEY != "DEMO_KEY"}


@router.get("/food/barcode/{code}")
async def barcode_lookup(code: str, user=Depends(current_user)):
    code = "".join(ch for ch in code if ch.isdigit())
    if not 6 <= len(code) <= 14:
        raise HTTPException(400, "Invalid barcode")
    if not _plausible_barcode(code):  # e.g. 000000000000 — well-formed but can't be a real product
        raise HTTPException(404, "We couldn't find this product.")
    cached = await db().product_cache.find_one({"barcode": code}, {"_id": 0})
    if cached and _age_days(cached["cached_at"]) < 30:
        if cached.get("product") is None:
            raise HTTPException(404, "We couldn't find this product.")
        return {"product": cached["product"], "cached": True}
    try:
        product = await run_in_threadpool(_off_barcode_sync, code)
    except Exception as e:
        logger.warning(f"barcode lookup failed: {e}")
        raise HTTPException(503, "Product database is unreachable. Try again in a moment.")
    await db().product_cache.update_one({"barcode": code}, {"$set": {"product": product, "cached_at": now_utc()}}, upsert=True)
    if not product:
        raise HTTPException(404, "We couldn't find this product.")
    return {"product": product, "cached": False}


# Defined last so the literal /food/search, /food/recent and /food/barcode/* GET routes always win over the id match.
@router.get("/food/{log_id}")
async def get_food(log_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    d = await db().food_logs.find_one({"_id": oid(log_id, "log id"), "user_id": user["_id"]})
    if not d:
        raise HTTPException(404, "Entry not found")
    return food_out(d, tz)
