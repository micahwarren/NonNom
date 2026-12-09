"""Water, weight, exercise, summaries, progress, Feed Me, Buddy cosmetics, achievements, analytics."""
from datetime import date, timedelta
import json
import os
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from core import ApiModel
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from core import (db, current_user, bearer, tz_dep, oid, now_utc, local_today, local_now, day_bounds, to_local_day, parse_day,
                  ai_gate, ai_record, ai_json, get_object_sync, is_premium, owns_upload_path, logger)
from meal_suggestions import clean_suggestions
from buddy_reactions import react_to_log
from achievements import ACHIEVEMENTS, compute_metrics, progress_for
from exercise_met import MET_TABLE, resolve, calories_burned, intensity_from_pace, catalog, levels_out, display_name
from nutrition import (build_day_summary, user_targets, effective_streak, freeze_status, check_achievements, is_consistent_day, target_history, targets_for_day, record_target_history, exercise_adds_calories, CONSISTENCY_TOLERANCE_KCAL,
                       COSMETICS, COSMETIC_BY_ID, DEFAULT_EQUIPPED, cosmetic_available, equipped_for, SCORE_EXPLANATION)

router = APIRouter()


class WaterIn(ApiModel):
    amount_ml: int = Field(ge=50, le=2000)


class WeightIn(ApiModel):
    weight_kg: float = Field(ge=30, le=350)
    logged_date: Optional[str] = None


class ExerciseIn(ApiModel):
    activity: str = Field(min_length=1, max_length=60)
    duration_min: int = Field(ge=1, le=600)
    calories_burned: Optional[int] = Field(default=None, ge=0, le=5000)  # None = logged without a personalised estimate
    activity_key: Optional[str] = Field(default=None, max_length=40)
    intensity: Optional[str] = Field(default=None, max_length=30)
    met: Optional[float] = Field(default=None, ge=0.5, le=25)
    details: Optional[str] = Field(default=None, max_length=200)
    source: Literal["manual", "ai"] = "manual"
    user_corrected: bool = False


class ExercisePatch(ApiModel):
    activity: Optional[str] = Field(default=None, min_length=1, max_length=60)
    duration_min: Optional[int] = Field(default=None, ge=1, le=600)
    calories_burned: Optional[int] = Field(default=None, ge=0, le=5000)
    intensity: Optional[str] = Field(default=None, max_length=30)
    details: Optional[str] = Field(default=None, max_length=200)


class ExerciseParseIn(ApiModel):
    text: str = Field(min_length=3, max_length=500)


class ExerciseEstimateIn(ApiModel):
    activity_key: str = Field(max_length=40)
    intensity: Optional[str] = Field(default=None, max_length=30)
    duration_min: int = Field(ge=1, le=600)


class EquipIn(ApiModel):
    category: Literal["skin", "hat", "glasses", "accessory", "outfit", "background", "shape", "shoes", "effect"]
    cosmetic_id: str


class EventsIn(ApiModel):
    events: list[dict] = Field(max_length=50)

    @field_validator("events")
    @classmethod
    def _cap_event_size(cls, events):
        for e in events:
            name = e.get("name")
            if not isinstance(name, str) or not 1 <= len(name) <= 64:
                raise ValueError("event name must be 1-64 characters")
            if len(json.dumps(e, default=str)) > 2048:
                raise ValueError("event payload too large")
        return events


# --- water -------------------------------------------------------------------
@router.post("/water", status_code=201)
@react_to_log("water")
async def log_water(body: WaterIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    now = now_utc()
    r = await db().water_logs.insert_one({"user_id": user["_id"], "amount_ml": body.amount_ml, "logged_at": now})
    unlocked = await check_achievements(user, tz)
    return {"id": str(r.inserted_id), "amount_ml": body.amount_ml, "logged_at": now.isoformat(), "unlocked": unlocked}


@router.delete("/water/{log_id}")
@react_to_log("water")
async def undo_water(log_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    r = await db().water_logs.delete_one({"_id": oid(log_id), "user_id": user["_id"]})
    if r.deleted_count == 0:
        raise HTTPException(404, "Not found")
    return {"deleted": True}


@router.post("/water/remove")
async def remove_water(body: WaterIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    """Take water back off today's total (e.g. an accidental extra cup). Newest entries go first; an entry larger than
    what's left to remove is shrunk rather than deleted, so the total drops by exactly the requested amount (or to 0).
    Deliberately quiet: no buddy reaction and the client shows no toast — it is an "oops" correction, not a log."""
    start, end = day_bounds(local_today(tz), tz)
    logs = await db().water_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}).sort("logged_at", -1).to_list(200)
    remaining, removed = body.amount_ml, 0
    for log in logs:
        if remaining <= 0:
            break
        if log["amount_ml"] <= remaining:
            await db().water_logs.delete_one({"_id": log["_id"]})
            removed += log["amount_ml"]; remaining -= log["amount_ml"]
        else:
            await db().water_logs.update_one({"_id": log["_id"]}, {"$inc": {"amount_ml": -remaining}})
            removed += remaining; remaining = 0
    total = sum(l["amount_ml"] for l in logs) - removed
    return {"removed_ml": removed, "water_ml": total}


@router.get("/water")
async def water_today(user=Depends(current_user), tz: int = Depends(tz_dep)):
    start, end = day_bounds(local_today(tz), tz)
    logs = await db().water_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}).sort("logged_at", -1).to_list(100)
    return [{"id": str(l["_id"]), "amount_ml": l["amount_ml"], "logged_at": l["logged_at"].isoformat()} for l in logs]


# --- weight & exercise -------------------------------------------------------
@router.post("/weight", status_code=201)
@react_to_log("weight")
async def log_weight(body: WeightIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    when = now_utc()
    if body.logged_date:
        d = parse_day(body.logged_date, tz)
        if d != local_today(tz):
            when = day_bounds(d, tz)[0] + timedelta(hours=12)
    r = await db().weight_logs.insert_one({"user_id": user["_id"], "weight_kg": round(body.weight_kg, 2), "logged_at": when, "source": "manual"})
    await db().users.update_one({"_id": user["_id"]}, {"$set": {"profile.weight_kg": round(body.weight_kg, 2)}})
    return {"id": str(r.inserted_id), "weight_kg": body.weight_kg, "logged_at": when.isoformat()}


@router.delete("/weight/{log_id}")
@react_to_log("weight")
async def delete_weight(log_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    r = await db().weight_logs.delete_one({"_id": oid(log_id), "user_id": user["_id"]})
    if r.deleted_count == 0:
        raise HTTPException(404, "Not found")
    return {"deleted": True}


EXERCISE_SYSTEM = (
    "You interpret a short exercise description. Return ONLY JSON: "
    '{"activity_key": one of ' + json.dumps(list(MET_TABLE.keys())) + ', "intensity": string|null, "duration_min": number|null, '
    '"distance_km": number|null, "details": short string}. '
    "intensity must be one of the level keys for that activity when the text implies it (e.g. brisk, vigorous, game, competitive, "
    "hatha, power) else null. Convert hours to minutes and miles to km. Never guess a duration that isn't stated or implied. "
    "Never output calories."
)


def _exercise_weight(user: dict) -> Optional[float]:
    """Current profile weight, or None. We never assume a body weight — MET estimates need the real one."""
    w = (user.get("profile") or {}).get("weight_kg")
    return float(w) if w else None


def _exercise_out(d: dict) -> dict:
    return {"id": str(d["_id"]), "activity": d["activity"], "duration_min": d["duration_min"], "calories_burned": d["calories_burned"],
            "activity_key": d.get("activity_key"), "intensity": d.get("intensity"), "met": d.get("met"), "details": d.get("details"),
            "intensity_display": display_name(d["activity_key"], d["intensity"]) if d.get("activity_key") and d.get("intensity") else (d.get("intensity") or None),
            "source": d.get("source", "manual"), "user_corrected": bool(d.get("user_corrected")),
            "logged_at": d["logged_at"].isoformat() if hasattr(d["logged_at"], "isoformat") else d["logged_at"]}


@router.post("/exercise/parse")
async def parse_exercise(body: ExerciseParseIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    """AI maps text → activity/intensity/duration; calories are computed here from MET × weight × hours."""
    await ai_gate(user, "exercise_parse", tz)
    try:
        parsed = await ai_json(EXERCISE_SYSTEM, body.text, model="gpt-5.4-mini")
    except Exception as e:
        logger.exception("exercise parse failed")
        await ai_record(user, "exercise_parse", "error", {"error": str(e)[:200]})
        raise HTTPException(503, "Couldn't understand that workout. Try 'walked 45 minutes' or pick an activity manually.")
    if not isinstance(parsed, dict):
        parsed = {}
    duration = parsed.get("duration_min")
    duration = int(round(float(duration))) if isinstance(duration, (int, float)) and 1 <= float(duration) <= 600 else None
    distance = parsed.get("distance_km")
    distance = float(distance) if isinstance(distance, (int, float)) and 0 < float(distance) < 500 else None
    act = str(parsed.get("activity_key") or "other")
    intensity = parsed.get("intensity") if isinstance(parsed.get("intensity"), str) else None
    pace_level = intensity_from_pace(act, distance, duration) if distance and duration else None
    key, lvl, met, label, assumed = resolve(act, pace_level or intensity)
    weight_kg = _exercise_weight(user)
    assumptions = []
    if assumed:
        assumptions.append(f"Intensity not stated — assumed {display_name(key, lvl)} ({label}).")
    if pace_level:
        assumptions.append(f"Pace from your distance and time → {label}.")
    if key == "other":
        assumptions.append("Activity not in our table — using a general effort value.")
    await ai_record(user, "exercise_parse", "ok", {"activity": key, "has_duration": duration is not None})
    return {
        "activity": MET_TABLE[key]["name"], "activity_key": key, "intensity": lvl, "intensity_label": label, "intensity_display": display_name(key, lvl), "met": met,
        "duration_min": duration, "needs_duration": duration is None, "needs_weight": weight_kg is None, "distance_km": distance,
        "details": str(parsed.get("details") or "")[:200], "weight_kg": weight_kg,
        "calories_burned": calories_burned(met, weight_kg, duration) if (duration and weight_kg) else None,
        "assumptions": assumptions, "method": "MET × body weight (kg) × hours — Compendium of Physical Activities",
        "levels": levels_out(key),
    }


@router.post("/exercise/estimate")
async def estimate_exercise(body: ExerciseEstimateIn, user=Depends(current_user)):
    """Deterministic re-estimate when the user changes duration/intensity on the confirm screen (no AI)."""
    key, lvl, met, label, assumed = resolve(body.activity_key, body.intensity)
    weight_kg = _exercise_weight(user)
    return {"activity_key": key, "intensity": lvl, "intensity_label": label, "intensity_display": display_name(key, lvl), "met": met, "weight_kg": weight_kg,
            "needs_weight": weight_kg is None, "calories_burned": calories_burned(met, weight_kg, body.duration_min) if weight_kg else None}


@router.get("/exercise/catalog")
async def exercise_catalog(user=Depends(current_user)):
    return {"activities": catalog()}


@router.get("/exercise")
async def list_exercise(date_str: Optional[str] = Query(default=None, alias="date"), user=Depends(current_user), tz: int = Depends(tz_dep)):
    day = parse_day(date_str, tz)
    start, end = day_bounds(day, tz)
    docs = await db().exercise_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}).sort("logged_at", -1).to_list(100)
    return {"items": [_exercise_out(d) for d in docs], "total_burned": sum(d.get("calories_burned") or 0 for d in docs)}


@router.post("/exercise", status_code=201)
@react_to_log("exercise")
async def log_exercise(body: ExerciseIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    now = now_utc()
    doc = {"user_id": user["_id"], **body.model_dump(), "logged_at": now}
    r = await db().exercise_logs.insert_one(doc)
    doc["_id"] = r.inserted_id
    unlocked = await check_achievements(user, tz)
    return {**_exercise_out(doc), "unlocked": unlocked}


@router.patch("/exercise/{log_id}")
@react_to_log("exercise")
async def edit_exercise(log_id: str, body: ExercisePatch, user=Depends(current_user), tz: int = Depends(tz_dep)):
    _id = oid(log_id, "log id")
    existing = await db().exercise_logs.find_one({"_id": _id, "user_id": user["_id"]})
    if not existing:
        raise HTTPException(404, "Entry not found")
    updates = body.model_dump(exclude_none=True)
    if not updates:
        return _exercise_out(existing)
    # Duration/intensity changes re-derive calories from MET unless the user typed calories themselves.
    weight_kg = _exercise_weight(user)
    if "calories_burned" not in updates and ("duration_min" in updates or "intensity" in updates) and existing.get("activity_key") and weight_kg:
        key, lvl, met, _label, _assumed = resolve(existing["activity_key"], updates.get("intensity", existing.get("intensity")))
        updates.update(intensity=lvl, met=met, calories_burned=calories_burned(met, weight_kg, updates.get("duration_min", existing["duration_min"])))
    if "calories_burned" in body.model_dump(exclude_none=True):
        updates["user_corrected"] = True
    await db().exercise_logs.update_one({"_id": _id}, {"$set": updates})
    return _exercise_out(await db().exercise_logs.find_one({"_id": _id}))


@router.delete("/exercise/{log_id}")
@react_to_log("exercise")
async def delete_exercise(log_id: str, user=Depends(current_user), tz: int = Depends(tz_dep)):
    r = await db().exercise_logs.delete_one({"_id": oid(log_id, "log id"), "user_id": user["_id"]})
    if r.deleted_count == 0:
        raise HTTPException(404, "Entry not found")
    return {"deleted": True}


# --- summaries ---------------------------------------------------------------
@router.get("/summary/today")
async def summary_today(user=Depends(current_user), tz: int = Depends(tz_dep)):
    s = await build_day_summary(user, local_today(tz), tz)
    s["streak_days"] = effective_streak(user, tz)
    s["streak_freeze"] = freeze_status(user, tz)
    s["level"] = int(user.get("level") or 1)
    s["leveled_today"] = user.get("last_level_up_day") == local_today(tz).isoformat()
    s["score_explanation"] = SCORE_EXPLANATION
    return s


@router.get("/summary/history")
async def summary_history(days: int = Query(default=7, ge=1, le=30), user=Depends(current_user), tz: int = Depends(tz_dep)):
    today = local_today(tz)
    return [await build_day_summary(user, today - timedelta(days=i), tz) for i in range(days)]


async def _daily_series(user, days: int, tz: int) -> list[dict]:
    """Aggregate food/water/exercise/weight per local day for the last `days` days in few queries."""
    today = local_today(tz)
    first = today - timedelta(days=days - 1)
    start, _ = day_bounds(first, tz)
    q = {"user_id": user["_id"], "logged_at": {"$gte": start}}
    by_day = {(first + timedelta(days=i)).isoformat(): {"date": (first + timedelta(days=i)).isoformat(), "calories": 0, "protein_g": 0.0,
              "carbs_g": 0.0, "fat_g": 0.0, "water_ml": 0, "burned": 0, "entries": 0, "weight_kg": None} for i in range(days)}
    async for f in db().food_logs.find(q, {"calories": 1, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "logged_at": 1}):
        d = by_day.get(to_local_day(f["logged_at"], tz).isoformat())
        if d:
            d["calories"] += int(f.get("calories", 0)); d["protein_g"] += f.get("protein_g", 0)
            d["carbs_g"] += f.get("carbs_g", 0); d["fat_g"] += f.get("fat_g", 0); d["entries"] += 1
    async for w in db().water_logs.find(q, {"amount_ml": 1, "logged_at": 1}):
        d = by_day.get(to_local_day(w["logged_at"], tz).isoformat())
        if d:
            d["water_ml"] += int(w.get("amount_ml", 0))
    async for e in db().exercise_logs.find(q, {"calories_burned": 1, "logged_at": 1}):
        d = by_day.get(to_local_day(e["logged_at"], tz).isoformat())
        if d:
            d["burned"] += int(e.get("calories_burned") or 0)
    async for wt in db().weight_logs.find(q, {"weight_kg": 1, "logged_at": 1}).sort("logged_at", 1):
        d = by_day.get(to_local_day(wt["logged_at"], tz).isoformat())
        if d:
            d["weight_kg"] = wt["weight_kg"]
    for d in by_day.values():
        for k in ("protein_g", "carbs_g", "fat_g"):
            d[k] = round(d[k], 1)
    return list(by_day.values())


@router.get("/progress")
async def progress(range_: int = Query(default=7, alias="range"), user=Depends(current_user), tz: int = Depends(tz_dep)):
    days = range_ if range_ in (7, 30, 90, 365) else 7
    series = await _daily_series(user, days, tz)
    t = user_targets(user)
    logged = [d for d in series if d["entries"] > 0]
    n = len(logged)
    avg_cal = round(sum(d["calories"] for d in logged) / n) if n else 0
    avg_protein = round(sum(d["protein_g"] for d in logged) / n) if n else 0
    avg_water = round(sum(d["water_ml"] for d in series if d["water_ml"] > 0) / max(1, len([d for d in series if d["water_ml"] > 0])))
    history = await target_history(user, tz)

    def consistent(d):
        snap = targets_for_day(history, d["date"])
        return snap is not None and is_consistent_day(d["calories"], d["burned"], snap["targets"]["calories"], snap.get("exercise_adds_calories", False))
    in_range = sum(1 for d in logged if consistent(d))
    known_days = sum(1 for d in logged if targets_for_day(history, d["date"]) is not None)
    # Weight journey: starting weight (onboarding / first-ever log) → latest log, plus the points inside the range.
    prof = user.get("profile") or {}
    first = await db().weight_logs.find_one({"user_id": user["_id"]}, sort=[("logged_at", 1)])
    latest = await db().weight_logs.find_one({"user_id": user["_id"]}, sort=[("logged_at", -1)])
    start_w = prof.get("start_weight_kg") or (first["weight_kg"] if first else prof.get("weight_kg"))
    end_w = latest["weight_kg"] if latest else prof.get("weight_kg")
    history = [{"date": d["date"], "weight_kg": d["weight_kg"]} for d in series if d["weight_kg"] is not None]
    start_date = to_local_day(first["logged_at"], tz).isoformat() if first else None
    if start_w is not None and (not history or ((not start_date or start_date <= history[0]["date"]) and abs(start_w - history[0]["weight_kg"]) > 0.01)):
        history.insert(0, {"date": start_date or series[0]["date"], "weight_kg": start_w, "is_start": True})
    return {
        "weight_history": history,
        "range_days": days, "series": series, "targets": t,
        "avg_calories": avg_cal, "avg_protein_g": avg_protein, "protein_pct": round(100 * avg_protein / max(t["protein_g"], 1)) if n else 0,
        "avg_water_ml": avg_water, "days_logged": n, "days_in_range": in_range, "days_with_known_goal": known_days,
        "consistency_tolerance_kcal": CONSISTENCY_TOLERANCE_KCAL, "exercise_adds_calories": exercise_adds_calories(user),
        "consistency_note": f"Consistent days are days you finish within {CONSISTENCY_TOLERANCE_KCAL} calories of your goal" + (" (goal includes that day's exercise calories)." if exercise_adds_calories(user) else "."),
        "weight_start_kg": start_w, "weight_end_kg": end_w,
        "streak_days": effective_streak(user, tz), "longest_streak": int(user.get("longest_streak", 0)),
        "goal_weight_kg": (user.get("profile") or {}).get("goal_weight_kg"),
    }


# --- Feed Me (AI meal suggestions) -------------------------------------------
FEED_SYSTEM = (
    "You are a practical nutrition assistant. Given what the user has left for today, suggest 3 realistic meals or snacks that fit. "
    "Respond ONLY with JSON: {\"suggestions\": [{\"name\": str, \"description\": str (<=18 words), \"reason\": str (<=20 words, reference the remaining targets), "
    "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number, \"servings\": int (usually 1), "
    "\"ingredients\": [{\"item\": str (ingredient name ONLY, e.g. 'cooked chicken breast' — never repeat the amount here), \"amount\": str (exact measurement with units, e.g. '6 oz (170 g)', '1 cup (185 g)', '1 tbsp (15 ml)')}] (3-10 items), "
    "\"recipe\": [str, str, ...] (3-6 short steps that reference the measured amounts)}]}. "
    "Calories and macros must be consistent with the listed ingredient amounts (use USDA-typical values; 4 kcal/g protein & carbs, 9 kcal/g fat). "
    "All four nutrition numbers are REQUIRED and are PER SERVING, never daily remaining values. Never return missing or all-zero meal macros. "
    "Ingredient amounts describe the full recipe; divide totals by servings for per-serving nutrition. "
    "Respect dietary preferences and allergies strictly. No medical claims."
)


def _clean_ingredient(g: dict) -> dict:
    item, amount = str(g.get("item", "")).strip(), str(g.get("amount", "")).strip()
    if amount and item.lower().startswith(amount.lower()):
        item = item[len(amount):].strip(" ,-–")
    return {"item": (item or str(g.get("item", "")))[:80], "amount": amount[:60]}


class FeedMeIn(ApiModel):
    exclude: list[str] = Field(default_factory=list, max_length=12)


# Quiet guardrail: idea generation is free for everyone, but a free account gets at most this many generations per local
# day so a refresh loop can't run up model costs. Not surfaced as a counter; a friendly 429 when reached.
FREE_IDEA_REFRESH_CAP = int(os.environ.get("FREE_IDEA_REFRESH_CAP", "30"))
IDEA_REFRESH_TYPE = "meal_idea_refresh"


async def _idea_refresh_gate(user: dict, tz: int):
    if is_premium(user):
        return
    start, end = day_bounds(local_today(tz), tz)
    used = await db().ai_usage.count_documents({"user_id": user["_id"], "type": IDEA_REFRESH_TYPE, "status": "ok", "created_at": {"$gte": start, "$lt": end}})
    if used >= FREE_IDEA_REFRESH_CAP:
        raise HTTPException(429, "That's plenty of ideas for one day! Pick one of these, or come back tomorrow for fresh ones.")


@router.post("/ai/feed-me")
async def feed_me(body: FeedMeIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    """Generates a set of ideas. Browsing/refreshing ideas is free (capped quietly for free accounts, see
    FREE_IDEA_REFRESH_CAP); the free allowance (meal_recommendation) is consumed only when the user actually logs one —
    see routes_food.log_suggestion."""
    await _idea_refresh_gate(user, tz)
    s = await build_day_summary(user, local_today(tz), tz)
    t = s["targets"]
    left = {"calories": round(t["calories"] - s["calories_in"] + s["exercise_adjustment"], 1), "protein_g": round(t["protein_g"] - s["protein_g"]),
            "carbs_g": round(t["carbs_g"] - s["carbs_g"]), "fat_g": round(t["fat_g"] - s["fat_g"])}
    start, end = day_bounds(local_today(tz), tz)
    eaten = [f["name"] async for f in db().food_logs.find({"user_id": user["_id"], "logged_at": {"$gte": start, "$lt": end}}, {"name": 1}).limit(15)]
    prof = user.get("profile") or {}
    hour = local_now(tz).hour
    prompt = (
        f"Remaining today: {max(0, left['calories'])} kcal, {max(0, left['protein_g'])}g protein, {max(0, left['carbs_g'])}g carbs, {max(0, left['fat_g'])}g fat. "
        f"Local time: {hour}:00. Goal: {prof.get('goal', 'maintain')}. Diet: {prof.get('diet') or 'no preference'}. "
        f"Allergies: {', '.join(prof.get('allergies') or []) or 'none'}. Already eaten today: {', '.join(eaten) or 'nothing yet'}. "
        f"Avoid suggesting: {', '.join(body.exclude) or 'nothing'}. "
        + ("Calories remaining are very low; suggest light snacks under 200 kcal." if left["calories"] < 250 else "")
    )
    try:
        parsed = await ai_json(FEED_SYSTEM, prompt, model="gpt-5.4-mini")
        try:
            sugg = clean_suggestions(parsed)
        except (ValueError, TypeError, KeyError) as invalid:
            logger.warning("Invalid meal nutrition; requesting one corrected response: %s", invalid)
            correction = prompt + "\nYour previous response had invalid nutrition. Return corrected complete meals with all four per-serving nutrition numbers and measured ingredients. Previous response: " + json.dumps(parsed)[:10000]
            parsed = await ai_json(FEED_SYSTEM, correction, model="gpt-5.4-mini")
            sugg = clean_suggestions(parsed)
    except Exception as e:
        logger.exception("feed-me failed")
        raise HTTPException(503, "Nom couldn't come up with a suggestion right now. Try again in a moment.")
    if not is_premium(user):
        await db().ai_usage.insert_one({"user_id": user["_id"], "type": IDEA_REFRESH_TYPE, "status": "ok", "created_at": now_utc(), "meta": {"n": len(sugg)}})
    return {"remaining": left, "suggestions": sugg, "data_source": "ai_estimate", "restaurants_available": False}


# --- saved meals (favorite Feed Me suggestions, one-tap re-log) --------------
class SavedMealIn(ApiModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    calories: int = Field(ge=0, le=5000)
    protein_g: float = Field(ge=0, le=500)
    carbs_g: float = Field(ge=0, le=1000)
    fat_g: float = Field(ge=0, le=500)
    servings: int = 1
    ingredients: list[dict] = []
    recipe: list[str] = []


def _saved_out(d: dict) -> dict:
    return {"id": str(d["_id"]), "name": d["name"], "description": d.get("description", ""), "calories": d["calories"],
            "protein_g": d["protein_g"], "carbs_g": d["carbs_g"], "fat_g": d["fat_g"], "servings": d.get("servings", 1),
            "ingredients": d.get("ingredients", []), "recipe": d.get("recipe", []), "times_logged": d.get("times_logged", 0),
            "created_at": d["created_at"].isoformat()}


@router.get("/saved-meals")
async def saved_meals(user=Depends(current_user)):
    docs = await db().saved_meals.find({"user_id": user["_id"]}).sort("created_at", -1).to_list(None)
    return {"items": [_saved_out(d) for d in docs]}


@router.post("/saved-meals", status_code=201)
async def save_meal(body: SavedMealIn, user=Depends(current_user)):
    if not is_premium(user) and await db().saved_meals.count_documents({"user_id": user["_id"]}) >= 100:
        raise HTTPException(400, "You can save up to 100 meals. Remove one to add another.")
    doc = {**body.model_dump(), "user_id": user["_id"], "created_at": now_utc(), "times_logged": 0}
    doc["ingredients"] = [{"item": str(g.get("item", ""))[:80], "amount": str(g.get("amount", ""))[:60]} for g in body.ingredients][:12]
    r = await db().saved_meals.insert_one(doc)
    doc["_id"] = r.inserted_id
    return _saved_out(doc)


@router.delete("/saved-meals/{meal_id}")
async def delete_saved(meal_id: str, user=Depends(current_user)):
    r = await db().saved_meals.delete_one({"_id": oid(meal_id), "user_id": user["_id"]})
    if not r.deleted_count:
        raise HTTPException(404, "Saved meal not found")
    return {"deleted": True}


class LogSavedIn(ApiModel):
    meal: Optional[Literal["breakfast", "lunch", "dinner", "snacks"]] = None


@router.post("/saved-meals/{meal_id}/log", status_code=201)
@react_to_log("food")
async def log_saved(meal_id: str, body: LogSavedIn, user=Depends(current_user), tz: int = Depends(tz_dep)):
    d = await db().saved_meals.find_one({"_id": oid(meal_id), "user_id": user["_id"]})
    if not d:
        raise HTTPException(404, "Saved meal not found")
    from routes_food import FoodIn, _doc_from, food_out, _after_log
    item = FoodIn(name=d["name"], calories=d["calories"], protein_g=d["protein_g"], carbs_g=d["carbs_g"], fat_g=d["fat_g"],
                  serving_label="1 serving", quantity=1, source="saved", data_source="ai_estimate")
    doc = _doc_from(item, user, tz, body.meal)
    r = await db().food_logs.insert_one(doc)
    doc["_id"] = r.inserted_id
    await db().saved_meals.update_one({"_id": d["_id"]}, {"$inc": {"times_logged": 1}})
    unlocked = await _after_log(user, tz)
    return {"entry": food_out(doc, tz), "unlocked": unlocked}


# --- Buddy cosmetics + achievements -----------------------------------------
@router.get("/buddy/cosmetics")
async def cosmetics(user=Depends(current_user), tz: int = Depends(tz_dep)):
    # Achievement rewards carry their requirement + live progress (same metrics the Achievements screen uses) so the
    # catalog can show "🏆 In Tune · 23 / 30 daily check-ins" without a second source of truth.
    rewards = {a["reward"]: a for a in ACHIEVEMENTS if a.get("reward")}
    try:
        metrics = await compute_metrics(user, user_targets(user), tz)
    except Exception:  # noqa: BLE001 — progress is decorative; never block the catalog
        metrics = None
    def ach(c):
        a = rewards.get(c["id"])
        if not a:
            return None
        return {"id": a["id"], "name": a["name"], "requirement": a["description"], **({"progress": progress_for(a, metrics)} if metrics is not None else {})}
    items = [{**c, "available": cosmetic_available(c, user), "owned": c["id"] in (user.get("unlocked_cosmetics") or []), "achievement": ach(c)}
             for c in sorted(COSMETICS, key=lambda c: (c["category"], c["sort_order"])) if c["active"]]
    return {"items": items, "equipped": equipped_for(user), "categories": ["shape", "skin", "hat", "glasses", "accessory", "outfit", "shoes", "background", "effect"]}


@router.post("/buddy/equip")
async def equip(body: EquipIn, user=Depends(current_user)):
    c = COSMETIC_BY_ID.get(body.cosmetic_id)
    if not c or c["category"] != body.category:
        raise HTTPException(404, "Cosmetic not found")
    if not cosmetic_available(c, user):
        raise HTTPException(402, "This item is part of NomNom Premium")
    await db().users.update_one({"_id": user["_id"]}, {"$set": {f"buddy.equipped.{body.category}": body.cosmetic_id}})
    fresh = await db().users.find_one({"_id": user["_id"]})
    return {"equipped": equipped_for(fresh)}


@router.get("/achievements")
async def achievements(user=Depends(current_user), tz: int = Depends(tz_dep)):
    await check_achievements(user, tz)
    fresh = await db().users.find_one({"_id": user["_id"]})
    have = {a["id"]: a["unlocked_at"] for a in fresh.get("achievements", [])}
    metrics = await compute_metrics(fresh, user_targets(fresh), tz)
    out = []
    for a in ACHIEVEMENTS:
        reward = COSMETIC_BY_ID.get(a.get("reward") or "")
        out.append({"id": a["id"], "name": a["name"], "description": a["description"], "icon": a["icon"], "group": a["group"],
                    "unlocked": a["id"] in have, "unlocked_at": have[a["id"]].isoformat() if a["id"] in have else None,
                    "reward_name": reward["name"] if reward else None, "progress": progress_for(a, metrics)})
    return {"achievements": out, "unlocked_count": len(have), "total": len(ACHIEVEMENTS)}


# --- analytics (provider-agnostic sink) --------------------------------------
@router.post("/analytics/events", status_code=202)
async def analytics_events(body: EventsIn, user=Depends(current_user)):
    docs = [{"user_id": user["_id"], "name": str(e.get("name", ""))[:60], "props": {k: v for k, v in (e.get("props") or {}).items() if k not in ("weight", "calories")},
             "client_ts": e.get("ts"), "created_at": now_utc()} for e in body.events if e.get("name")]
    if docs:
        await db().analytics_events.insert_many(docs)
    return {"accepted": len(docs)}


# --- files -------------------------------------------------------------------
async def user_from_token_or_header(token: Optional[str] = Query(default=None), creds=Depends(bearer)):
    if creds is None and token:
        from fastapi.security import HTTPAuthorizationCredentials
        creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    return await current_user(creds)


@router.get("/files/{path:path}")
async def get_file(path: str, user=Depends(user_from_token_or_header)):
    # Ownership is decided from the authenticated user's own upload folder only — never from a food_log row that references the
    # path (a log can be created by any account) and never from a substring match (defeated by '..' segments).
    if not owns_upload_path(path, user["_id"]):
        raise HTTPException(404, "Not found")
    try:
        content, ctype = await run_in_threadpool(get_object_sync, path)
    except Exception:
        raise HTTPException(404, "Image not found")
    return Response(content=content, media_type=ctype)


# --- dev tools (preview only; enabled with ENABLE_DEV_TOOLS=true) -------------
@router.post("/dev/advance-day")
async def dev_advance_day(user=Depends(current_user), tz: int = Depends(tz_dep)):
    """Simulates a day passing for THIS user only: shifts all their logs, streak markers and posts back 24h."""
    import os
    from datetime import timedelta as _td
    if os.environ.get("ENABLE_DEV_TOOLS", "").lower() != "true":
        raise HTTPException(404, "Not found")
    shift = _td(days=1)
    for coll, field in (("food_logs", "logged_at"), ("water_logs", "logged_at"), ("exercise_logs", "logged_at"), ("weight_logs", "logged_at"),
                        ("ai_usage", "created_at"), ("social_posts", "created_at"), ("saved_meals", "created_at")):
        async for d in db()[coll].find({"user_id": user["_id"]}, {field: 1}):
            await db()[coll].update_one({"_id": d["_id"]}, {"$set": {field: d[field] - shift}})
    def back(s):
        return (date.fromisoformat(s) - shift).isoformat() if s else s
    upd = {"last_logged_day": back(user.get("last_logged_day")), "last_level_up_day": back(user.get("last_level_up_day")),
           "last_freeze_day": back(user.get("last_freeze_day"))}
    await db().users.update_one({"_id": user["_id"]}, {"$set": upd})
    # Unique per shift so repeated advances never collide on the dedupe_key unique index.
    stamp = f":shifted-{int(now_utc().timestamp() * 1000)}"
    await db().social_posts.update_many({"user_id": user["_id"]}, [{"$set": {"dedupe_key": {"$concat": ["$dedupe_key", stamp]}}}])
    return {"ok": True, "today": local_today(tz).isoformat(), "last_logged_day": upd["last_logged_day"], "streak_days": user.get("streak_days", 0), "level": user.get("level", 1)}
