"""NomNom API entrypoint. Routes live in routes_*.py; shared helpers in core.py; nutrition logic in nutrition.py.

If PROXY_UPSTREAM_URL is set, `app` is a pass-through to that URL (see proxy.py) and this process never touches a database.
That mode is for the old Emergent deployment after cutover, so app builds that still call the Emergent URL keep working.
"""
import os

if os.environ.get("PROXY_UPSTREAM_URL"):
    from proxy import app  # noqa: F401
else:
    from api_app import app  # noqa: F401
