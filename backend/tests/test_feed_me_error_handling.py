"""Live integration tests for POST /api/ai/feed-me after the 502→503 refactor.

Covers:
  - Happy path: authenticated call returns 3 well-formed suggestions in <45s.
  - No HTTPException(502,...) remains anywhere in backend/*.py (excluding tests).
  - Unauthed call is 401 (never 502 HTML from the proxy).

Unit-level 503 behaviour + ai_usage no-op is already covered by
backend/tests/test_iteration6_meal_suggestions_unit.py and
backend/tests/security/test_feed_me_refresh_usage.py.
"""
import os
import re
import time
from pathlib import Path

import pytest
import requests

BASE_URL = os.environ["EXPO_PUBLIC_BACKEND_URL"].rstrip("/") if os.environ.get("EXPO_PUBLIC_BACKEND_URL") else "https://health-buddy-223.preview.emergentagent.com"
EMAIL = "nomvis@nomnom.app"
PASSWORD = "NomVis123!"


@pytest.fixture(scope="module")
def auth_token() -> str:
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": EMAIL, "password": PASSWORD}, timeout=30)
    assert r.status_code == 200, f"login failed: {r.status_code} {r.text[:300]}"
    tok = r.json().get("access_token")
    assert tok, "no access_token"
    return tok


class TestFeedMeHappyPath:
    def test_feed_me_returns_three_valid_suggestions(self, auth_token: str):
        start = time.time()
        r = requests.post(
            f"{BASE_URL}/api/ai/feed-me",
            headers={"Authorization": f"Bearer {auth_token}", "Content-Type": "application/json", "X-TZ-Offset": "0"},
            json={"exclude": []},
            timeout=50,
        )
        elapsed = time.time() - start
        assert elapsed < 45, f"took {elapsed:.1f}s (must be < 45s)"
        assert r.status_code == 200, f"status={r.status_code} body={r.text[:400]}"
        assert "application/json" in r.headers.get("content-type", "")
        body = r.json()
        assert "suggestions" in body and "remaining" in body
        sugg = body["suggestions"]
        assert isinstance(sugg, list) and len(sugg) == 3, f"got {len(sugg)} suggestions"
        for s in sugg:
            for k in ("name", "calories", "protein_g", "carbs_g", "fat_g"):
                assert k in s, f"missing {k} in {s}"
            assert isinstance(s["calories"], int) and s["calories"] > 0
            assert s["protein_g"] > 0 or s["carbs_g"] > 0 or s["fat_g"] > 0
            assert isinstance(s.get("ingredients", []), list)


class TestNo502InBackend:
    def test_no_httpexception_502_literals_in_backend(self):
        root = Path("/app/backend")
        offenders: list[str] = []
        pattern = re.compile(r"HTTPException\s*\(\s*502")
        for p in root.rglob("*.py"):
            if "tests" in p.parts:
                continue
            text = p.read_text()
            for i, line in enumerate(text.splitlines(), 1):
                if pattern.search(line):
                    offenders.append(f"{p}:{i}: {line.strip()}")
        assert not offenders, "legacy 502s remain:\n" + "\n".join(offenders)


class TestAuthRequired:
    def test_unauthed_feed_me_is_json_401(self):
        r = requests.post(f"{BASE_URL}/api/ai/feed-me", json={"exclude": []}, timeout=30)
        assert r.status_code == 401, f"got {r.status_code}: {r.text[:200]}"
        assert "application/json" in r.headers.get("content-type", "")
        # Body must be JSON, not an HTML proxy page.
        assert not r.text.lstrip().startswith("<")
