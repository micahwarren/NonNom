"""Backend AI key re-sync verification tests.

Covers:
- Login for premium QA user
- Exercise parse (AI + MET)
- Food describe (AI natural-language)
- Mood checkin (AI/keywords) and cleanup
"""
import os
import re
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "https://health-buddy-223.preview.emergentagent.com").rstrip("/")
API = f"{BASE_URL}/api"

EMAIL = "qa.nom.premium@example.com"
PASSWORD = "NomQaPremium2026!"


@pytest.fixture(scope="module")
def token():
    r = requests.post(
        f"{API}/auth/login",
        json={"email": EMAIL, "password": PASSWORD},
        headers={"X-TZ-Offset": "0", "Content-Type": "application/json"},
        timeout=30,
    )
    assert r.status_code == 200, f"login failed: {r.status_code} {r.text[:200]}"
    data = r.json()
    tok = data.get("token") or data.get("access_token")
    assert tok, f"no token in login response keys={list(data.keys())}"
    return tok


@pytest.fixture(scope="module")
def headers(token):
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "X-TZ-Offset": "0",
    }


# --- Exercise parse (AI + MET) ---
def test_exercise_parse(headers):
    r = requests.post(
        f"{API}/exercise/parse",
        json={"text": "jogged for 30 minutes"},
        headers=headers,
        timeout=60,
    )
    assert r.status_code == 200, f"status={r.status_code} body={r.text[:300]}"
    body = r.json()
    # look through common shapes
    activity_key = body.get("activity_key") or (body.get("exercise") or {}).get("activity_key")
    duration = body.get("duration_min") or (body.get("exercise") or {}).get("duration_min")
    calories = body.get("calories_burned") or (body.get("exercise") or {}).get("calories_burned")
    assert activity_key in ("running", "walking"), f"activity_key={activity_key} body={body}"
    assert duration == 30, f"duration_min={duration}"
    assert isinstance(calories, (int, float)) and calories > 0, f"calories_burned={calories}"


# --- Food describe (AI natural-language) ---
def test_food_describe(headers):
    r = requests.post(
        f"{API}/food/describe",
        json={"text": "two scrambled eggs and a slice of toast"},
        headers=headers,
        timeout=60,
    )
    assert r.status_code == 200, f"status={r.status_code} body={r.text[:300]}"
    body = r.json()
    items = body.get("items") or body.get("foods") or []
    assert isinstance(items, list) and len(items) > 0, f"no items: {body}"
    has_cal = any(
        (isinstance(it, dict) and (it.get("calories") or it.get("kcal") or 0) > 0) for it in items
    )
    assert has_cal, f"no item with calories>0: {items}"


# --- Mood checkin (AI/keywords) ---
def test_mood_checkin_and_cleanup(headers):
    r = requests.post(
        f"{API}/mood/checkin",
        json={"states": [], "text": "my brain feels foggy and my legs are jelly"},
        headers=headers,
        timeout=60,
    )
    assert r.status_code == 200, f"status={r.status_code} body={r.text[:300]}"
    body = r.json()
    checkin = body.get("checkin") or body
    states = checkin.get("states") or []
    method = checkin.get("method") or body.get("method")
    assert isinstance(states, list) and len(states) > 0, f"empty states: {checkin}"
    assert method in ("ai", "keywords"), f"unexpected method={method}"

    # cleanup
    r2 = requests.delete(f"{API}/mood/today", headers=headers, timeout=30)
    assert r2.status_code in (200, 204), f"delete status={r2.status_code} body={r2.text[:200]}"


# --- Backend error log scan for AI 401/403 during test window ---
def test_no_ai_auth_errors_in_backend_log():
    path = "/var/log/supervisor/backend.err.log"
    if not os.path.exists(path):
        pytest.skip("backend.err.log not present")
    with open(path, "r", errors="ignore") as f:
        # inspect the tail (last ~400 lines) which covers this test run
        lines = f.readlines()[-800:]
    offenders = []
    for line in lines:
        # ignore unrelated push relay lines (placeholder EMERGENT_PUSH_KEY in preview → expected 401s, best-effort sends)
        if "/push/users/register" in line or "/push/trigger" in line:
            continue
        # (?<![,:.\d]) keeps log timestamps like "18:25:26,401" from matching as a status code
        if re.search(r"(?<![,:.\d])(401|403)\b", line) and re.search(
            r"(openai|anthropic|gemini|emergent|litellm|llm|Unauthorized|Forbidden|api\.emergent)",
            line,
            re.IGNORECASE,
        ):
            offenders.append(line.strip()[:200])
    assert not offenders, f"found AI 401/403 lines: {offenders[:5]}"
