"""Pre-TestFlight cleanup regressions: dev-tool production gating, legal copy free of draft language, 18+ consistency."""
import re

import pytest
import pytest_asyncio
from fastapi import FastAPI
import httpx

import legal_docs
import routes_auth
import routes_mood
import routes_tracking

DRAFT_MARKERS = ["[", "]", "bracket", "app owner", "needs to supply", "qualified attorney", "attorney", "TODO", "TBD", "placeholder", "lorem"]


@pytest_asyncio.fixture
async def api(harness):
    app = FastAPI()
    for r in (routes_auth.router, routes_tracking.router, routes_mood.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "rc@example.com", "password": "pw-123456", "name": "RC", "accept_terms": True})
        yield c, {"Authorization": "Bearer " + r.json()["access_token"]}


def _all_text(doc: dict) -> list[str]:
    return [doc["title"], doc["intro"], doc["effective"]] + [t for s in doc["sections"] for t in [s["h"], *s["p"]]]


# --- 1. Simulate next day: backend gate ----------------------------------------
@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, "false", "0", "", "True "])
async def test_dev_advance_day_is_404_unless_enabled_exactly(api, monkeypatch, value):
    c, h = api
    if value is None:
        monkeypatch.delenv("ENABLE_DEV_TOOLS", raising=False)
    else:
        monkeypatch.setenv("ENABLE_DEV_TOOLS", value)
    r = await c.post("/api/dev/advance-day", headers=h)
    assert r.status_code == 404
    assert r.json() == {"detail": "Not found"}


@pytest.mark.asyncio
async def test_dev_advance_day_requires_auth_even_when_enabled(api, monkeypatch):
    c, _ = api
    monkeypatch.setenv("ENABLE_DEV_TOOLS", "true")
    assert (await c.post("/api/dev/advance-day")).status_code == 401


@pytest.mark.asyncio
async def test_dev_advance_day_works_only_in_preview(api, monkeypatch):
    c, h = api
    monkeypatch.setenv("ENABLE_DEV_TOOLS", "true")
    r = await c.post("/api/dev/advance-day", headers=h)
    assert r.status_code == 200 and r.json()["ok"] is True


# --- 3. Legal copy: no draft/template language, consistent identity --------------
@pytest.mark.parametrize("doc", list(legal_docs.LEGAL_DOCS.values()), ids=["terms", "privacy"])
def test_legal_docs_have_no_draft_language(doc):
    for text in _all_text(doc):
        low = text.lower()
        for marker in DRAFT_MARKERS:
            assert marker.lower() not in low, (doc["title"], marker, text)
        assert not re.search(r"\b(todo|tbd|fixme|xxx)\b", low), text


@pytest.mark.parametrize("doc", list(legal_docs.LEGAL_DOCS.values()), ids=["terms", "privacy"])
def test_legal_docs_business_identity_consistent(doc):
    body = "\n".join(_all_text(doc))
    assert "Nom Apps LLC" in body
    assert "Wisconsin limited liability company" in body
    assert "support@nomappsllc.com" in body
    for stale in ("@example.com", "healthbuddy", "Emergent Labs LLC", "[COMPANY", "[CONTACT"):
        assert stale not in body, stale


def test_legal_versions_match_effective_dates():
    assert legal_docs.TERMS["version"] == legal_docs.TERMS_VERSION == "2026-10-01"
    assert legal_docs.TERMS["effective"] == "October 1, 2026"
    assert legal_docs.PRIVACY["version"] == legal_docs.PRIVACY_VERSION == "2026-11-01"
    assert legal_docs.PRIVACY["effective"] == "November 1, 2026"


def test_terms_eligibility_is_strictly_18_plus():
    body = "\n".join(_all_text(legal_docs.TERMS)).lower()
    assert "at least 18 years old" in body
    assert "if you are under 18, do not create an account" in body
    for exception in ("parent or guardian", "age of majority", "parental consent", "under 13", "13 years"):
        assert exception not in body, exception
    privacy = "\n".join(_all_text(legal_docs.PRIVACY)).lower()
    assert "not directed to children under 18" in privacy


@pytest.mark.asyncio
async def test_served_legal_docs_match_source_and_versions(api):
    c, _ = api
    for key in ("terms", "privacy"):
        r = await c.get(f"/api/legal/{key}")
        assert r.status_code == 200 and r.json() == legal_docs.LEGAL_DOCS[key]
    v = (await c.get("/api/legal/versions")).json()
    assert v == {"terms_version": "2026-10-01", "privacy_version": "2026-11-01"}


@pytest.mark.asyncio
async def test_old_terms_acceptance_requires_reacceptance(api, harness):
    """Users who accepted Terms 2026-06-01 are re-prompted; accepting records the new version."""
    c, h = api
    _, database, _ = harness
    await database.users.update_one({"email": "rc@example.com"}, {"$set": {"legal_acceptance.terms_version": "2026-06-01"}})
    me = (await c.get("/api/auth/me", headers=h)).json()
    assert me["legal"]["update_required"] is True
    assert me["legal"]["current_terms_version"] == "2026-10-01"
    acc = (await c.post("/api/me/legal/accept", headers=h)).json()
    assert acc["terms_version"] == "2026-10-01" and acc["privacy_version"] == "2026-11-01" and acc["update_required"] is False
    assert (await c.get("/api/auth/me", headers=h)).json()["legal"]["update_required"] is False


# --- 5. Signup/onboarding age: backend rejects < 18 ------------------------------
@pytest.mark.asyncio
@pytest.mark.parametrize("age", [0, 12, 17])
async def test_onboarding_rejects_under_18(api, age):
    c, h = api
    prof = {"goal": "maintain", "age": age, "height_cm": 175, "weight_kg": 70, "sex": "male", "activity_level": "light", "units": "metric"}
    assert (await c.post("/api/me/onboarding", headers=h, json={"profile": prof})).status_code == 422
    assert (await c.patch("/api/me", headers=h, json={"profile": {"age": age}})).status_code == 422
    assert (await c.post("/api/me/targets/preview", headers=h, json=prof)).status_code == 422


@pytest.mark.asyncio
async def test_onboarding_accepts_18(api):
    c, h = api
    prof = {"goal": "maintain", "age": 18, "height_cm": 175, "weight_kg": 70, "sex": "male", "activity_level": "light", "units": "metric"}
    r = await c.post("/api/me/onboarding", headers=h, json={"profile": prof})
    assert r.status_code == 200, r.text
    assert r.json()["profile"]["age"] == 18
