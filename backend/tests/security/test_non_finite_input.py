"""Regression: non-finite numbers (NaN/Infinity) in request bodies are a clean 422, not a 500 — and validation errors never echo
the raw request body back."""
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
import httpx

import server  # installs the RequestValidationError handler on server.app
import routes_auth
import routes_food
import routes_tracking


@pytest_asyncio.fixture
async def api(harness):
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, server._validation_error)
    for r in (routes_auth.router, routes_food.router, routes_tracking.router):
        app.include_router(r, prefix="/api")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/signup", json={"email": "n@example.com", "password": "pw-123456", "name": "N", "accept_terms": True})
        yield c, {"Authorization": "Bearer " + r.json()["access_token"], "Content-Type": "application/json"}


CASES = [
    ("POST", "/api/food", b'{"name":"x","calories":NaN}'),
    ("POST", "/api/food", b'{"name":"x","calories":Infinity}'),
    ("POST", "/api/food/batch", b'{"items":[{"name":"x","calories":-Infinity}]}'),
    ("POST", "/api/water", b'{"amount_ml":NaN}'),
    ("POST", "/api/weight", b'{"weight_kg":Infinity}'),
    ("POST", "/api/exercise", b'{"activity":"x","duration_min":NaN,"calories_burned":1}'),
    ("POST", "/api/saved-meals", b'{"name":"x","calories":NaN,"protein_g":0,"carbs_g":0,"fat_g":0}'),
    ("PATCH", "/api/me", b'{"targets":{"calories":NaN}}'),
    ("POST", "/api/me/onboarding", b'{"name":"x","profile":{"weight_kg":NaN}}'),
]


@pytest.mark.asyncio
async def test_non_finite_numbers_are_422_without_echoing_input(api):
    c, h = api
    for method, path, body in CASES:
        r = await c.request(method, path, headers=h, content=body)
        assert r.status_code == 422, (path, r.status_code, r.text[:120])
        err = r.json()["detail"][0]
        assert set(err) == {"loc", "msg", "type"} and "input" not in r.text
        assert "finite" in err["msg"]


@pytest.mark.asyncio
async def test_secret_looking_bodies_are_not_echoed_in_validation_errors(api):
    c, h = api
    r = await c.post("/api/food", headers=h, content=b'{"name":"SG.should-never-echo","calories":"abc"}')
    assert r.status_code == 422 and "should-never-echo" not in r.text
