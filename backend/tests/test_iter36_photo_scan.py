"""Iteration 36: photo scan smoke + EXIF rotation."""
import base64
import io
import os
import time

import pytest
import requests
from dotenv import dotenv_values
from PIL import Image

ENV = dotenv_values(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
BASE = os.environ.get("TEST_BASE_URL", "http://localhost:8001")


@pytest.fixture(scope="module")
def tok():
    r = requests.post(f"{BASE}/api/auth/login", json={"email": "nomvis@nomnom.app", "password": "NomVis123!"}, timeout=15)
    assert r.status_code == 200, r.text
    return r.json().get("access_token")


def _hdr(t):
    return {"Authorization": f"Bearer {t}"}


def test_photo_analyze_and_discard(tok):
    path = "/app/marketing/google-play/source/meal-photo.jpg"
    b64 = base64.b64encode(open(path, "rb").read()).decode()
    t0 = time.time()
    r = requests.post(f"{BASE}/api/food/photo/analyze", json={"image_base64": b64}, headers=_hdr(tok), timeout=45)
    elapsed = time.time() - t0
    print("elapsed", elapsed)
    if r.status_code == 429:
        pytest.skip(f"AI quota exhausted for nomvis: {r.text}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("title")
    items = body.get("items") or []
    assert len(items) >= 3, f"items={items}"
    for it in items:
        assert it.get("calories", 0) > 0
        assert "protein_g" in it or "protein" in it
    assert body.get("image_path"), "image_path missing"
    scan_id = body.get("scan_id") or body.get("id")
    assert scan_id
    d = requests.post(f"{BASE}/api/food/photo/{scan_id}/discard", headers=_hdr(tok), timeout=20)
    assert d.status_code in (200, 204), d.text


def _rotated_jpeg_bytes():
    # Create 3000x2000 landscape, red/green/blue bands, embed EXIF Orientation=6 (rotate 270CW for display).
    img = Image.new("RGB", (3000, 2000), (10, 10, 10))
    for x in range(0, 3000, 300):
        img.paste((x // 12 % 256, 100, 150), (x, 0, x + 300, 2000))
    buf = io.BytesIO()
    # EXIF Orientation=6 marker
    exif_bytes = Image.Exif()
    exif_bytes[274] = 6
    img.save(buf, format="JPEG", exif=exif_bytes.tobytes(), quality=85)
    return buf.getvalue()


def test_photo_exif_rotation_and_stored_portrait(tok):
    raw = _rotated_jpeg_bytes()
    b64 = base64.b64encode(raw).decode()
    r = requests.post(f"{BASE}/api/food/photo/analyze", json={"image_base64": b64}, headers=_hdr(tok), timeout=45)
    if r.status_code == 429:
        pytest.skip(f"AI quota exhausted: {r.text}")
    assert r.status_code == 200, r.text
    body = r.json()
    img_path = body.get("image_path")
    assert img_path
    f = requests.get(f"{BASE}/api/files/{img_path}", headers=_hdr(tok), timeout=20)
    assert f.status_code == 200, f.text
    out = Image.open(io.BytesIO(f.content))
    # Expected portrait after EXIF transpose: original 3000x2000 landscape with Orientation=6 → displayed portrait.
    # Server caps longest side at 1280. For portrait that means height=1280, width=853 (±2).
    print("stored", out.size, "exif-orient", out.getexif().get(274))
    assert out.height >= out.width, f"stored not portrait: {out.size}"
    assert 1270 <= out.height <= 1290
    assert 840 <= out.width <= 870
    orient = out.getexif().get(274)
    assert orient in (None, 1), f"EXIF orientation still present: {orient}"
    scan_id = body.get("scan_id") or body.get("id")
    if scan_id:
        requests.post(f"{BASE}/api/food/photo/{scan_id}/discard", headers=_hdr(tok), timeout=20)
