"""Pass-through mode: forward every request to PROXY_UPSTREAM_URL unchanged.

Deploy this on the old Emergent backend after the data cutover (set PROXY_UPSTREAM_URL=https://api.<your-domain>).
App builds that still have the Emergent URL baked in then read and write the new database, so nothing is split between
two databases. It needs no database, AI, storage or push credentials.
"""
import os

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import Response

UPSTREAM = os.environ["PROXY_UPSTREAM_URL"].rstrip("/")
HOP_BY_HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
              "transfer-encoding", "upgrade", "host", "content-length", "content-encoding"}

client = httpx.AsyncClient(base_url=UPSTREAM, timeout=httpx.Timeout(120.0, connect=10.0), follow_redirects=False)
app = FastAPI(title="NomNom pass-through", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/healthz")
async def healthz():
    return {"ok": True, "mode": "proxy"}


@app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])
async def forward(path: str, request: Request):
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP_BY_HOP}
    fwd = request.headers.get("x-forwarded-for")
    client_ip = request.client.host if request.client else ""
    headers["x-forwarded-for"] = f"{fwd}, {client_ip}" if fwd else client_ip
    headers["x-nomnom-via"] = "emergent-proxy"
    upstream = await client.request(request.method, "/" + path, params=request.query_params, headers=headers,
                                    content=await request.body())
    out_headers = {k: v for k, v in upstream.headers.items() if k.lower() not in HOP_BY_HOP}
    return Response(content=upstream.content, status_code=upstream.status_code, headers=out_headers)
