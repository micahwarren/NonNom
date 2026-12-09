"""One-time RevenueCat customer cleanup for NomNom (audit first, delete only an approved list).

Usage (from /app/backend):
  python3 scripts/revenuecat_cleanup.py                # Phase 1: DRY RUN — read-only, writes a report, deletes nothing
  python3 scripts/revenuecat_cleanup.py --apply scripts/reports/<approved>.json   # Phase 2: delete ONLY ids in that file

Decision rules (uncertainty ⇒ KEEP):
  KEEP if any: id matches a current Mongo user · $email attribute present · any subscription/purchase/receipt (incl. sandbox,
  expired, non-subscription) · any current or past entitlement · promotional grant · alias to an identified id · fetch error.
  PROPOSE DELETE only if: anonymous ($RCAnonymousID:…) AND none of the above.
  ORPHANED ACCOUNT ID (separate bucket, needs explicit approval): identified 24-hex id with no Mongo user AND none of the above
  — created by the v1 GET-subscriber verifier for accounts that were later deleted / test accounts.
Purchase-transfer history is not exposed by the API; a transfer needs a store receipt, so "no receipt ever"
(original_purchase_date null + zero purchases) is the proxy. Anything with a receipt is KEEP.
"""
import argparse
import asyncio
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

import httpx
from dotenv import load_dotenv
from pymongo import MongoClient

HERE = Path(__file__).resolve().parent
load_dotenv(HERE.parent / ".env")
PROJECT_ID = os.environ.get("REVENUECAT_PROJECT_ID", "proj14ab3918")
K1 = os.environ["REVENUECAT_SECRET_API_KEY"].strip()
K2 = os.environ["REVENUECAT_V2_SECRET_API_KEY"].strip()
V2 = f"https://api.revenuecat.com/v2/projects/{PROJECT_ID}"
V1 = "https://api.revenuecat.com/v1/subscribers/"
REPORTS = HERE / "reports"
HEX24 = re.compile(r"^[0-9a-f]{24}$")
ANON = "$RCAnonymousID:"


def iso(ms):
    """RevenueCat v2 timestamps are epoch milliseconds."""
    if ms is None:
        return None
    try:
        return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
    except (TypeError, ValueError, OSError):
        return str(ms)[:10]


def log(*a):
    print(datetime.now().strftime("%H:%M:%S"), *a, flush=True)


async def get(client: httpx.AsyncClient, url: str, key: str, params=None):
    """GET with 429/5xx backoff. Returns (json | None, error | None)."""
    for attempt in range(6):
        try:
            r = await client.get(url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"}, params=params)
        except httpx.HTTPError as e:
            await asyncio.sleep(1.5 * (attempt + 1)); err = f"network:{type(e).__name__}"; continue
        if r.status_code == 200:
            return r.json(), None
        if r.status_code == 429 or r.status_code >= 500:
            await asyncio.sleep(float(r.headers.get("Retry-After", 2 * (attempt + 1)))); err = f"http_{r.status_code}"; continue
        return None, f"http_{r.status_code}"
    return None, err


async def list_customers(client) -> list[dict]:
    out, after = [], None
    while True:
        params = {"limit": 1000}
        if after:
            params["starting_after"] = after
        data, err = await get(client, f"{V2}/customers", K2, params)
        if err:
            raise RuntimeError(f"listing customers failed: {err}")
        out += data.get("items", [])
        if not data.get("next_page") or not data["items"]:
            return out
        after = data["items"][-1]["id"]


async def inspect(client, cust: dict, mongo_ids: set[str], sem: asyncio.Semaphore) -> dict:
    cid = cust["id"]
    row = {"app_user_id": cid, "anonymous": cid.startswith(ANON), "mongo_user": cid in mongo_ids,
           "first_seen_at": iso(cust.get("first_seen_at")), "last_seen_at": iso(cust.get("last_seen_at")),
           "last_seen_platform": cust.get("last_seen_platform"), "last_seen_app_version": cust.get("last_seen_app_version"),
           "email_present": False, "purchases": False, "entitlement_history": False, "promotional": False, "aliases": False,
           "alias_ids": [], "receipt": False, "active_premium": False, "errors": [], "keep_reasons": []}
    enc = quote(cid, safe="")
    async with sem:
        results = await asyncio.gather(
            get(client, f"{V2}/customers/{enc}/attributes", K2), get(client, f"{V2}/customers/{enc}/subscriptions", K2),
            get(client, f"{V2}/customers/{enc}/purchases", K2), get(client, f"{V2}/customers/{enc}/aliases", K2),
            get(client, f"{V2}/customers/{enc}/active_entitlements", K2), get(client, V1 + enc, K1))
    (attrs, e1), (subs, e2), (purch, e3), (aliases, e4), (active, e5), (v1, e6) = results
    for e in (e1, e2, e3, e4, e5, e6):
        if e:
            row["errors"].append(e)
    if attrs:
        for a in attrs.get("items", []):
            if a.get("name") == "$email" and (a.get("value") or "").strip():
                row["email_present"] = True
    if subs and subs.get("items"):
        row["purchases"] = True
        if any(s.get("store") == "promotional" for s in subs["items"]):
            row["promotional"] = True
    if purch and purch.get("items"):
        row["purchases"] = True
    if active and active.get("items"):
        row["entitlement_history"] = True
        row["active_premium"] = True
    if aliases:
        ids = [a.get("id") for a in aliases.get("items", []) if a.get("id") and a.get("id") != cid]
        row["alias_ids"] = ids
        row["aliases"] = any(not i.startswith(ANON) for i in ids)
        if any(i in mongo_ids for i in ids):
            row["mongo_user"] = True
    if v1:
        s = v1.get("subscriber", {})
        if s.get("subscriptions") or s.get("non_subscriptions") or s.get("other_purchases"):
            row["purchases"] = True
        if any(v.get("store") == "promotional" for v in (s.get("subscriptions") or {}).values()):
            row["promotional"] = True
        if s.get("entitlements"):
            row["entitlement_history"] = True
        if s.get("original_purchase_date") or s.get("original_application_version"):
            row["receipt"] = True
        sa = s.get("subscriber_attributes") or {}
        if (sa.get("$email") or {}).get("value", "").strip():
            row["email_present"] = True
        oid = s.get("original_app_user_id")
        if oid and oid != cid:
            row["alias_ids"] = sorted(set(row["alias_ids"] + [oid]))
            row["aliases"] = row["aliases"] or not oid.startswith(ANON)
            row["mongo_user"] = row["mongo_user"] or oid in mongo_ids
    for flag, reason in (("mongo_user", "current NomNom account"), ("email_present", "$email attribute"), ("purchases", "purchase/subscription history"),
                         ("receipt", "store receipt on file"), ("entitlement_history", "entitlement (current or past)"),
                         ("promotional", "promotional grant"), ("aliases", "alias to identified id")):
        if row[flag]:
            row["keep_reasons"].append(reason)
    if row["errors"]:
        row["decision"] = "MANUAL_REVIEW"; row["reason"] = "incomplete record: " + ", ".join(row["errors"])
    elif row["keep_reasons"]:
        row["decision"] = "KEEP"; row["reason"] = "; ".join(row["keep_reasons"])
    elif row["anonymous"]:
        row["decision"] = "PROPOSE_DELETE"; row["reason"] = "anonymous id, no Mongo user, no email, no purchases/receipt, no entitlements, no promo grant, no identified alias"
    elif HEX24.match(cid):
        row["decision"] = "ORPHANED_ACCOUNT_ID"; row["reason"] = "identified Mongo-style id with no current NomNom account (deleted/test account), no email, no purchases/receipt, no entitlements, no alias"
    else:
        row["decision"] = "MANUAL_REVIEW"; row["reason"] = "unrecognised id format — not anonymous, not a NomNom account id"
    return row


def write_report(rows: list[dict], total: int, tag: str) -> Path:
    REPORTS.mkdir(exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    counts = {k: sum(1 for r in rows if r["decision"] == k) for k in ("KEEP", "PROPOSE_DELETE", "ORPHANED_ACCOUNT_ID", "MANUAL_REVIEW")}
    summary = {"generated_at": ts, "project_id": PROJECT_ID, "total_customers_scanned": total, "mode": tag, **{k.lower(): v for k, v in counts.items()},
               "active_premium_customers": sum(1 for r in rows if r["active_premium"])}
    (REPORTS / f"revenuecat_cleanup_{tag}_{ts}.json").write_text(json.dumps({"summary": summary, "customers": rows}, indent=2))
    md = [f"# RevenueCat cleanup — {tag} ({ts})", "", f"- Project: `{PROJECT_ID}`", f"- Total customers scanned: **{total}**",
          f"- Definitely KEPT: **{counts['KEEP']}**", f"- Proposed for deletion (anonymous orphans): **{counts['PROPOSE_DELETE']}**",
          f"- Orphaned account ids (identified, no NomNom account — needs explicit approval): **{counts['ORPHANED_ACCOUNT_ID']}**",
          f"- Manual review: **{counts['MANUAL_REVIEW']}**", f"- Customers with active Premium (never touched): **{summary['active_premium_customers']}**", ""]
    yn = lambda b: "yes" if b else "no"
    for bucket, title in (("PROPOSE_DELETE", "Proposed deletions"), ("ORPHANED_ACCOUNT_ID", "Orphaned account ids (approve separately)"),
                          ("MANUAL_REVIEW", "Manual review"), ("KEEP", "Kept")):
        sub = [r for r in rows if r["decision"] == bucket]
        md += [f"## {title} ({len(sub)})", ""]
        if sub:
            md += ["| App User ID | anonymous | email | purchases | entitlement history | aliases | Mongo user | platform | first seen | reason |", "|---|---|---|---|---|---|---|---|---|---|"]
            for r in sub:
                md.append(f"| `{r['app_user_id']}` | {yn(r['anonymous'])} | {yn(r['email_present'])} | {yn(r['purchases'] or r['receipt'])} | {yn(r['entitlement_history'])} | "
                          f"{yn(bool(r['alias_ids']))} | {yn(r['mongo_user'])} | {r['last_seen_platform'] or '—'} | {r['first_seen_at'] or '—'} | {r['reason']} |")
        md.append("")
    p = REPORTS / f"revenuecat_cleanup_{tag}_{ts}.md"
    p.write_text("\n".join(md))
    return p


async def dry_run():
    db = MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]
    mongo_ids = {str(d["_id"]) for d in db.users.find({}, {"_id": 1})}
    log(f"current NomNom users in Mongo: {len(mongo_ids)}")
    async with httpx.AsyncClient(timeout=30) as client:
        customers = await list_customers(client)
        log(f"RevenueCat customers listed: {len(customers)}")
        sem = asyncio.Semaphore(3)
        rows = await asyncio.gather(*(inspect(client, c, mongo_ids, sem) for c in customers))
    rows = sorted(rows, key=lambda r: (r["decision"], r["first_seen_at"] or ""))
    p = write_report(rows, len(customers), "dryrun")
    s = json.loads((p.with_suffix(".json")).read_text())["summary"]
    log("SUMMARY", json.dumps(s, indent=2))
    log(f"report: {p}")


async def apply(approved_path: str):
    approved = json.loads(Path(approved_path).read_text())
    ids = approved if isinstance(approved, list) else approved.get("approved_ids", [])
    db = MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]
    mongo_ids = {str(d["_id"]) for d in db.users.find({}, {"_id": 1})}
    results = []
    async with httpx.AsyncClient(timeout=30) as client:
        before = len(await list_customers(client))
        sem = asyncio.Semaphore(3)
        for cid in ids:
            # Re-verify right before deleting: the record must STILL qualify (no email/purchases/entitlement, not a current user).
            row = await inspect(client, {"id": cid}, mongo_ids, sem)
            # Only anonymous orphans are deletable in this run (Bucket A). Anything else, or anything that changed, is skipped.
            if row["decision"] != "PROPOSE_DELETE" or row["active_premium"] or row["errors"]:
                results.append({"app_user_id": cid, "status": "SKIPPED", "detail": f"no longer qualifies: {row['decision']} — {row['reason']}"})
                log("SKIP", cid, row["decision"]); continue
            r = await client.delete(V1 + quote(cid, safe=""), headers={"Authorization": f"Bearer {K1}", "Accept": "application/json"})
            ok = r.status_code in (200, 404)
            results.append({"app_user_id": cid, "status": "DELETED" if ok else "FAILED", "detail": f"http_{r.status_code}"})
            log("DELETED" if ok else "FAILED", cid, r.status_code)
            await asyncio.sleep(0.3)
        await asyncio.sleep(5)
        remaining = await list_customers(client)
        after = len(remaining)
        # Post-check: every customer the dry run decided to KEEP / hold for Bucket B must still exist.
        protected = approved.get("protected_ids", []) if isinstance(approved, dict) else []
        remaining_ids = {c["id"] for c in remaining}
        missing_protected = [i for i in protected if i not in remaining_ids]
    REPORTS.mkdir(exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = {"applied_at": ts, "customers_before": before, "customers_after": after,
           "deleted": sum(1 for x in results if x["status"] == "DELETED"), "failed": sum(1 for x in results if x["status"] == "FAILED"),
           "skipped": sum(1 for x in results if x["status"] == "SKIPPED"), "protected_checked": len(protected),
           "protected_missing": missing_protected, "results": results}
    p = REPORTS / f"revenuecat_cleanup_apply_{ts}.json"
    p.write_text(json.dumps(out, indent=2))
    log("APPLY SUMMARY", json.dumps({k: v for k, v in out.items() if k != "results"}, indent=2)); log(f"log: {p}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", metavar="APPROVED_JSON", help="delete ONLY the ids listed in this file (after explicit approval)")
    a = ap.parse_args()
    if a.apply:
        print("APPLY MODE — deleting approved ids. Ctrl-C within 5s to abort.", flush=True); time.sleep(5)
        asyncio.run(apply(a.apply))
    else:
        print("DRY RUN — read-only, nothing will be deleted.", flush=True)
        asyncio.run(dry_run())
