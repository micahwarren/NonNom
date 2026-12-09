"""Achievement catalog + deterministic evaluation from stored activity.

Everything here is computed from persisted logs (food, water, exercise, weight, mood check-ins) and the stored streak, so
refreshing a screen can never unlock anything, and long-time users are credited retroactively. Nothing rewards undereating,
excessive exercise or rapid weight loss: calorie awards require landing *within* range, exercise awards are session/minute
counts with modest ceilings, and weight awards only count the habit of weighing in.
"""
from datetime import timedelta

from core import db, local_today, to_local_day
from nutrition import is_consistent_day, target_history, targets_for_day

# --- catalog -------------------------------------------------------------------
# metric: what to compare; threshold: >= value. Order = display order. "reward" = cosmetic unlocked with the badge.
# Progression (rebalanced June 2026, user-approved): Starter 1–7 · Common 10–14 · Cool 20–30 · Rare 45–60 · Legendary 100.
# Cumulative metrics count total qualifying days/actions; only the Streaks group and Perfect Week are consecutive.
# IDs are stable storage keys and intentionally no longer encode the threshold (e.g. "meals_500" now = 150 foods).
ACHIEVEMENTS = [
    # Streaks (consecutive logged days)
    {"id": "streak_3", "name": "Three Day Streak", "description": "Logged 3 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 3},
    {"id": "streak_7", "name": "Seven Day Streak", "description": "Logged 7 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 7, "reward": "acc_headband"},
    {"id": "streak_14", "name": "Two Week Streak", "description": "Logged 14 days in a row", "icon": "flame", "group": "Streaks", "metric": "streak", "threshold": 14},
    {"id": "streak_30", "name": "Thirty Day Streak", "description": "Logged 30 days in a row", "icon": "trophy", "group": "Streaks", "metric": "streak", "threshold": 30, "reward": "hat_gold_crown"},
    {"id": "streak_60", "name": "Sixty Day Streak", "description": "Logged 60 days in a row", "icon": "trophy", "group": "Streaks", "metric": "streak", "threshold": 60, "reward": "hat_ufo"},
    {"id": "streak_100", "name": "Century Streak", "description": "Logged 100 days in a row", "icon": "medal", "group": "Streaks", "metric": "streak", "threshold": 100, "reward": "outfit_superhero"},
    {"id": "streak_180", "name": "Half-Year Streak", "description": "Logged 180 days in a row", "icon": "medal", "group": "Streaks", "metric": "streak", "threshold": 180},
    {"id": "streak_365", "name": "Full Year Streak", "description": "Logged 365 days in a row", "icon": "ribbon", "group": "Streaks", "metric": "streak", "threshold": 365},
    # Meals logged (total entries)
    {"id": "first_meal", "name": "First Meal", "description": "Logged your first meal", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 1},
    {"id": "meals_10", "name": "Getting Started", "description": "Logged 10 foods", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 10},
    {"id": "meals_50", "name": "Regular", "description": "Logged 50 foods", "icon": "restaurant", "group": "Meals", "metric": "meals", "threshold": 50},
    {"id": "meals_100", "name": "Foodie", "description": "Logged 100 foods", "icon": "fast-food", "group": "Meals", "metric": "meals", "threshold": 100},
    {"id": "meals_250", "name": "Dedicated", "description": "Logged 250 foods", "icon": "fast-food", "group": "Meals", "metric": "meals", "threshold": 250},
    {"id": "meals_500", "name": "Meal Master", "description": "Logged 150 foods", "icon": "pizza", "group": "Meals", "metric": "meals", "threshold": 150, "reward": "hat_chef"},
    {"id": "meals_2500", "name": "Mission Logger", "description": "Logged 400 foods", "icon": "ribbon", "group": "Meals", "metric": "meals", "threshold": 400, "reward": "outfit_astronaut"},
    {"id": "meals_1000", "name": "Seven Fifty", "description": "Logged 750 foods", "icon": "pizza", "group": "Meals", "metric": "meals", "threshold": 750},
    {"id": "early_bird", "name": "Early Bird", "description": "Logged breakfast 3 times", "icon": "sunny", "group": "Meals", "metric": "breakfasts", "threshold": 3, "reward": "acc_sweatband"},
    {"id": "early_bird_50", "name": "Morning Person", "description": "Logged breakfast 20 times", "icon": "sunny", "group": "Meals", "metric": "breakfasts", "threshold": 20},
    # Protein-goal days
    {"id": "protein_pro", "name": "Protein Pro", "description": "Reached your protein target", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 1},
    {"id": "protein_7", "name": "Protein Week", "description": "Hit your protein target on 7 days", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 7},
    {"id": "protein_30", "name": "Protein Fortnight", "description": "Hit your protein target on 14 days", "icon": "barbell", "group": "Protein", "metric": "protein_days", "threshold": 14, "reward": "outfit_gym"},
    {"id": "protein_100", "name": "Protein Powerhouse", "description": "Hit your protein target on 45 days", "icon": "medal", "group": "Protein", "metric": "protein_days", "threshold": 45},
    {"id": "protein_365", "name": "Protein Legend", "description": "Hit your protein target on 100 days", "icon": "ribbon", "group": "Protein", "metric": "protein_days", "threshold": 100},
    # Calorie-goal days (within ±10% of target — over *or* under doesn't count)
    {"id": "on_target_1", "name": "On Target", "description": "Finished a day within 300 kcal of your goal", "icon": "locate", "group": "Calories", "metric": "range_days", "threshold": 1},
    {"id": "perfect_week", "name": "Perfect Week", "description": "7 days in a row within 300 kcal of your goal", "icon": "star", "group": "Calories", "metric": "range_streak", "threshold": 7},
    {"id": "on_target_30", "name": "Steady Three Weeks", "description": "20 days within 300 kcal of your goal", "icon": "star", "group": "Calories", "metric": "range_days", "threshold": 20, "reward": "outfit_business"},
    {"id": "on_target_365", "name": "Balanced Sixty", "description": "60 days within 300 kcal of your goal", "icon": "ribbon", "group": "Calories", "metric": "range_days", "threshold": 60, "reward": "bg_confetti"},
    {"id": "on_target_100", "name": "Balanced 100", "description": "100 days within 300 kcal of your goal", "icon": "medal", "group": "Calories", "metric": "range_days", "threshold": 100},
    # Hydration
    {"id": "hydrated", "name": "Hydrated", "description": "Reached your water goal", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 1},
    {"id": "water_7", "name": "Hydration Habit", "description": "Hit your water goal on 7 days", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 7},
    {"id": "water_30", "name": "Well Watered", "description": "Hit your water goal on 10 days", "icon": "water", "group": "Hydration", "metric": "water_days", "threshold": 10, "reward": "acc_floatie"},
    {"id": "water_100", "name": "Ocean Nom", "description": "Hit your water goal on 25 days", "icon": "medal", "group": "Hydration", "metric": "water_days", "threshold": 25, "reward": "bg_ocean"},
    {"id": "water_365", "name": "Tidal Legend", "description": "Hit your water goal on 100 days", "icon": "ribbon", "group": "Hydration", "metric": "water_days", "threshold": 100},
    # Exercise (sessions + total minutes; moderate ceilings on purpose)
    {"id": "move_1", "name": "First Move", "description": "Logged your first workout", "icon": "walk", "group": "Exercise", "metric": "exercise_sessions", "threshold": 1},
    {"id": "move_10", "name": "Getting Active", "description": "Logged 10 workouts", "icon": "walk", "group": "Exercise", "metric": "exercise_sessions", "threshold": 10},
    {"id": "move_50", "name": "Regular Mover", "description": "Logged 20 workouts", "icon": "bicycle", "group": "Exercise", "metric": "exercise_sessions", "threshold": 20, "reward": "outfit_athlete"},
    {"id": "move_200", "name": "Athlete", "description": "Logged 50 workouts", "icon": "medal", "group": "Exercise", "metric": "exercise_sessions", "threshold": 50, "reward": "shoes_rocket"},
    {"id": "minutes_600", "name": "Ten Hours Moving", "description": "10 hours of logged activity", "icon": "time", "group": "Exercise", "metric": "exercise_minutes", "threshold": 600},
    {"id": "minutes_3000", "name": "Twenty-Five Hours Moving", "description": "25 hours of logged activity", "icon": "time", "group": "Exercise", "metric": "exercise_minutes", "threshold": 1500},
    {"id": "active_days_30", "name": "Active Month", "description": "Exercised on 30 different days", "icon": "calendar", "group": "Exercise", "metric": "exercise_days", "threshold": 30},
    {"id": "active_days_100", "name": "Active 100", "description": "Exercised on 100 different days", "icon": "ribbon", "group": "Exercise", "metric": "exercise_days", "threshold": 100},
    # Weight tracking (the habit of weighing in — not the direction)
    {"id": "weigh_1", "name": "Baseline", "description": "Logged your first weigh-in", "icon": "scale", "group": "Progress", "metric": "weigh_ins", "threshold": 1},
    {"id": "weigh_10", "name": "Trend Watcher", "description": "Logged 10 weigh-ins", "icon": "scale", "group": "Progress", "metric": "weigh_ins", "threshold": 10},
    {"id": "weigh_30", "name": "Data Driven", "description": "Logged 30 weigh-ins", "icon": "analytics", "group": "Progress", "metric": "weigh_ins", "threshold": 30},
    {"id": "weigh_100", "name": "Long Game", "description": "Logged 100 weigh-ins", "icon": "medal", "group": "Progress", "metric": "weigh_ins", "threshold": 100},
    # Mood check-ins
    {"id": "mood_1", "name": "Checked In", "description": "Told Nom how you feel", "icon": "heart", "group": "Check-ins", "metric": "mood_checkins", "threshold": 1},
    {"id": "mood_7", "name": "Self Aware", "description": "7 daily check-ins", "icon": "heart", "group": "Check-ins", "metric": "mood_checkins", "threshold": 7},
    {"id": "mood_30", "name": "In Tune", "description": "10 daily check-ins", "icon": "heart-circle", "group": "Check-ins", "metric": "mood_checkins", "threshold": 10, "reward": "outfit_pajamas"},
    {"id": "mood_100", "name": "Mindful 45", "description": "45 daily check-ins", "icon": "medal", "group": "Check-ins", "metric": "mood_checkins", "threshold": 45},
    # Consistency (distinct days with any activity)
    {"id": "days_7", "name": "First Week", "description": "Used NomNom on 7 days", "icon": "calendar", "group": "Consistency", "metric": "active_days", "threshold": 7},
    {"id": "days_30", "name": "One Month In", "description": "Used NomNom on 30 days", "icon": "calendar", "group": "Consistency", "metric": "active_days", "threshold": 30},
    {"id": "days_100", "name": "Forty-Five Days", "description": "Used NomNom on 45 days", "icon": "medal", "group": "Consistency", "metric": "active_days", "threshold": 45, "reward": "bg_night"},
    {"id": "days_365", "name": "A Hundred Days With Nom", "description": "Used NomNom on 100 days", "icon": "ribbon", "group": "Consistency", "metric": "active_days", "threshold": 100, "reward": "outfit_pirate"},
]
ACHIEVEMENT_BY_ID = {a["id"]: a for a in ACHIEVEMENTS}


# --- metrics -------------------------------------------------------------------
async def compute_metrics(user: dict, targets: dict, tz: int) -> dict:
    """Lifetime counters from stored data. Goal-based day counts (protein / water / calorie range) only include days whose
    applicable targets are known from `target_history`; older days are skipped rather than judged against today's goals."""
    history = await target_history(user, tz)
    uid = user["_id"]
    today = local_today(tz)
    metrics = {
        "streak": max(int(user.get("streak_days") or 0), int(user.get("longest_streak") or 0)),
        "meals": await db().food_logs.count_documents({"user_id": uid}),
        "breakfasts": await db().food_logs.count_documents({"user_id": uid, "meal": "breakfast"}),
        "exercise_sessions": await db().exercise_logs.count_documents({"user_id": uid}),
        "weigh_ins": await db().weight_logs.count_documents({"user_id": uid}),
        "mood_checkins": await db().mood_checkins.count_documents({"user_id": uid, "states.0": {"$exists": True}}),
    }
    # Per-day rollups across the whole history.
    day: dict[str, dict] = {}

    def bucket(ts):
        k = to_local_day(ts, tz).isoformat()
        return day.setdefault(k, {"cal": 0, "protein": 0.0, "water": 0, "burned": 0, "minutes": 0, "entries": 0, "exercise": 0})

    async for f in db().food_logs.find({"user_id": uid}, {"calories": 1, "protein_g": 1, "logged_at": 1}):
        d = bucket(f["logged_at"]); d["cal"] += int(f.get("calories") or 0); d["protein"] += float(f.get("protein_g") or 0); d["entries"] += 1
    async for w in db().water_logs.find({"user_id": uid}, {"amount_ml": 1, "logged_at": 1}):
        bucket(w["logged_at"])["water"] += int(w.get("amount_ml") or 0)
    async for e in db().exercise_logs.find({"user_id": uid}, {"calories_burned": 1, "duration_min": 1, "logged_at": 1}):
        d = bucket(e["logged_at"]); d["burned"] += int(e.get("calories_burned") or 0); d["minutes"] += int(e.get("duration_min") or 0); d["exercise"] += 1
    async for wt in db().weight_logs.find({"user_id": uid}, {"logged_at": 1}):
        bucket(wt["logged_at"])
    async for m in db().mood_checkins.find({"user_id": uid}, {"date": 1}):
        day.setdefault(m["date"], {"cal": 0, "protein": 0.0, "water": 0, "burned": 0, "minutes": 0, "entries": 0, "exercise": 0})

    protein_days = water_days = range_days = exercise_days = 0
    minutes = 0
    range_ok: set[str] = set()
    for k, d in day.items():
        if d["exercise"]:
            exercise_days += 1
        minutes += d["minutes"]
        snap = targets_for_day(history, k)
        if snap is None:
            continue  # goal for that day unknown → not counted for goal-based badges
        t = snap["targets"]
        if d["protein"] >= t["protein_g"]:
            protein_days += 1
        if d["water"] >= t["water_ml"]:
            water_days += 1
        # Today only counts once the day is over (it can still change).
        if k != today.isoformat() and d["entries"] and is_consistent_day(d["cal"], d["burned"], t["calories"], snap.get("exercise_adds_calories", False)):
            range_days += 1; range_ok.add(k)
    # Longest run of consecutive in-range days (for Perfect Week).
    best = run = 0
    for i in range(400):
        k = (today - timedelta(days=1 + i)).isoformat()
        if k in range_ok:
            run += 1; best = max(best, run)
        else:
            run = 0
    metrics.update(protein_days=protein_days, water_days=water_days, range_days=range_days, range_streak=best,
                   exercise_days=exercise_days, exercise_minutes=minutes, active_days=len(day))
    return metrics


def earned_ids(metrics: dict) -> set[str]:
    return {a["id"] for a in ACHIEVEMENTS if metrics.get(a["metric"], 0) >= a["threshold"]}


def progress_for(a: dict, metrics: dict) -> dict:
    v = metrics.get(a["metric"], 0)
    return {"value": int(v), "threshold": a["threshold"], "pct": min(1.0, v / a["threshold"]) if a["threshold"] else 1.0}
