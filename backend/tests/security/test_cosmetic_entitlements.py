"""Cosmetic entitlement matrix: every cosmetic belongs to exactly one of FREE / PREMIUM / ACHIEVEMENT; the only free
starters are Classic Nom, Classic + Peach skins, Baseball Cap, Fresh Kicks (+ the None/default slots); achievement rewards
are never purchasable and survive a Premium lapse; premium never grants rewards; equipped_for() falls back safely."""
import pytest

import nutrition as n
from achievements import ACHIEVEMENTS

REWARDS = {a["reward"] for a in ACHIEVEMENTS if a.get("reward")}


def test_every_cosmetic_has_exactly_one_clear_category():
    for c in n.COSMETICS:
        assert c["unlock_type"] in ("free", "premium", "achievement"), c["id"]
        assert c["premium_required"] == (c["unlock_type"] == "premium"), c["id"]  # no "premium + achievement" contradictions
    assert {c["id"] for c in n.COSMETICS if c["unlock_type"] == "free"} == n.FREE_COSMETIC_IDS
    assert {c["id"] for c in n.COSMETICS if c["unlock_type"] == "achievement"} == REWARDS == set(n.ACHIEVEMENT_REWARD_ORDER)
    assert all(n.COSMETIC_BY_ID[d] in n.COSMETICS and n.COSMETIC_BY_ID[d]["unlock_type"] == "free" for d in n.DEFAULT_EQUIPPED.values())


def test_free_starters_are_exactly_the_four_plus_defaults():
    names = {n.COSMETIC_BY_ID[i]["name"] for i in n.FREE_COSMETIC_IDS}
    assert {"Classic Nom", "Classic", "Peach", "Baseball Cap", "Fresh Kicks"} <= names
    assert names - {"Classic Nom", "Classic", "Peach", "Baseball Cap", "Fresh Kicks"} <= {"None", "Barefoot", "Cream"}
    assert "acc_scarf" not in n.COSMETIC_BY_ID and "acc_foam" not in n.COSMETIC_BY_ID  # retired at the owner's request


def test_achievement_order_is_by_difficulty_not_alphabetical():
    by_reward = {a["reward"]: a for a in ACHIEVEMENTS if a.get("reward")}
    thresholds = [by_reward[r]["threshold"] for r in n.ACHIEVEMENT_REWARD_ORDER]
    assert thresholds[0] == 3 and thresholds[1] == 7 and thresholds[-2:] == [100, 100]  # Starter … Legendary
    # thresholds of different metrics are not comparable (150 foods vs 20 workouts), but within one metric the order
    # must strictly climb — e.g. streak rewards 7 → 30 → 60 → 100
    by_metric: dict = {}
    for r in n.ACHIEVEMENT_REWARD_ORDER:
        by_metric.setdefault(by_reward[r]["metric"], []).append(by_reward[r]["threshold"])
    for metric, ts in by_metric.items():
        assert ts == sorted(ts), metric
    assert n.ACHIEVEMENT_REWARD_ORDER != sorted(n.ACHIEVEMENT_REWARD_ORDER)
    # rewards sort after every free/premium item in the same category
    for c in n.COSMETICS:
        if c["unlock_type"] == "achievement":
            assert c["sort_order"] >= 100
        else:
            assert c["sort_order"] < 100


@pytest.mark.parametrize("plan", ["free", "premium"])
def test_availability_matrix(monkeypatch, plan):
    monkeypatch.setattr(n, "is_premium", lambda u: u.get("plan") == "premium")
    user = {"plan": plan, "unlocked_cosmetics": ["outfit_pajamas"], "buddy": {"equipped": {"outfit": "outfit_pajamas", "hat": "hat_beanie", "shoes": "shoes_rocket"}}}
    avail = {c["id"]: n.cosmetic_available(c, user) for c in n.COSMETICS}
    for free_id in n.FREE_COSMETIC_IDS:
        assert avail[free_id]
    assert avail["outfit_pajamas"]            # earned reward: usable on free AND premium
    assert not avail["shoes_rocket"]           # unearned reward: premium does NOT grant it
    assert avail["hat_beanie"] == (plan == "premium")
    eq = n.equipped_for(user)
    assert eq["outfit"] == "outfit_pajamas" and eq["shoes"] == "shoes_none"  # unearned reward equipped → safe default
    assert eq["hat"] == ("hat_beanie" if plan == "premium" else "hat_none")  # premium lapse → default, ownership untouched
    assert user["buddy"]["equipped"]["hat"] == "hat_beanie"  # no DB write, no data loss


def test_rebalanced_progression_tiers():
    """User-approved June 2026 rebalance: Starter 1–7 · Common 10–14 · Cool 20–30 · Rare 45–60 · Legendary 100.
    Only the Streaks group and Perfect Week are consecutive; nothing asks for more than 100 qualifying days, and the two
    Legendary rewards are the only cosmetics at the 100 mark."""
    by_reward = {a["reward"]: a for a in ACHIEVEMENTS if a.get("reward")}
    assert by_reward["acc_sweatband"]["threshold"] == 3
    assert by_reward["acc_floatie"]["threshold"] == 10 and by_reward["outfit_pajamas"]["threshold"] == 10
    assert by_reward["outfit_gym"]["threshold"] == 14
    assert by_reward["outfit_business"]["threshold"] == 20 and by_reward["bg_ocean"]["threshold"] == 25
    assert by_reward["hat_chef"]["threshold"] == 150 and by_reward["outfit_athlete"]["threshold"] == 20
    assert by_reward["bg_night"]["threshold"] == 45 and by_reward["bg_confetti"]["threshold"] == 60
    assert by_reward["hat_ufo"]["id"] == "streak_60" and by_reward["hat_ufo"]["threshold"] == 60
    assert by_reward["outfit_astronaut"]["threshold"] == 400 and by_reward["shoes_rocket"]["threshold"] == 50
    legendary = {r for r, a in by_reward.items() if a["metric"] in ("streak", "active_days") and a["threshold"] == 100}
    assert legendary == {"outfit_superhero", "outfit_pirate"} == n.LEGENDARY_COSMETIC_IDS
    for a in ACHIEVEMENTS:
        if a["metric"].endswith("_days") or a["metric"] in ("streak", "mood_checkins", "weigh_ins"):
            assert a["threshold"] <= 365 and (a.get("reward") is None or a["threshold"] <= 100), a["id"]
    consecutive = {a["id"] for a in ACHIEVEMENTS if a["metric"] in ("streak", "range_streak")}
    assert all(i.startswith("streak_") or i == "perfect_week" for i in consecutive)
    assert all(c.get("legendary") is (c["id"] in n.LEGENDARY_COSMETIC_IDS) for c in n.COSMETICS if c["unlock_type"] == "achievement")
    assert len({a["id"] for a in ACHIEVEMENTS}) == len(ACHIEVEMENTS) == 53  # no achievements added or removed
