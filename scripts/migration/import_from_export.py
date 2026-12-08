#!/usr/bin/env python3
"""Copy NomNom's data and meal photos out of the Emergent deployment into your own MongoDB + S3-compatible bucket.

Reads the export endpoints in backend/routes_migration.py (enabled with MIGRATION_EXPORT_TOKEN on the Emergent backend).
Every document keeps its original _id, so logins, history and RevenueCat purchases (keyed by user _id) line up.
Safe to re-run: documents are upserted by _id and photos already in the bucket are skipped.

Usage (environment variables, never put secrets on the command line):
  SOURCE_URL=https://<current-emergent-backend>   MIGRATION_EXPORT_TOKEN=...
  TARGET_MONGO_URL=mongodb+srv://...              TARGET_DB=nomnom
  S3_BUCKET=... S3_ENDPOINT_URL=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... [S3_REGION=auto]
  python scripts/migration/import_from_export.py [--fresh] [--skip-photos] [--only users,food_logs]

--fresh drops each target collection before copying it. Use it for the final pass during the maintenance window so
records deleted since the first pass don't linger.
Requires: pip install pymongo requests boto3
"""
import argparse
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import requests
from bson import json_util
from pymongo import MongoClient, ReplaceOne

SKIP_COLLECTIONS = {"search_cache", "product_cache"}  # rebuildable caches; pass --include-caches to copy anyway


def env(name: str) -> str:
    v = os.environ.get(name, "").strip()
    if not v:
        sys.exit(f"Missing environment variable {name}")
    return v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--skip-photos", action="store_true")
    ap.add_argument("--include-caches", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--page", type=int, default=1000)
    args = ap.parse_args()

    src = env("SOURCE_URL").rstrip("/") + "/api/admin/export"
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {env('MIGRATION_EXPORT_TOKEN')}"
    target = MongoClient(env("TARGET_MONGO_URL"))[env("TARGET_DB")]

    def get(path, **params):
        r = s.get(src + path, params=params, timeout=300)
        r.raise_for_status()
        return r

    info = json_util.loads(get("/collections").text)
    print(f"Source database: {info['db']}  (maintenance mode: {info['maintenance']})")
    only = {x for x in args.only.split(",") if x}
    report = []
    for coll in info["collections"]:
        name = coll["name"]
        if only and name not in only:
            continue
        if name in SKIP_COLLECTIONS and not args.include_caches:
            print(f"  skip {name} (cache)")
            continue
        if args.fresh:
            target.drop_collection(name)
        copied, after = 0, None
        while True:
            params = {"limit": args.page}
            if after:
                params["after"] = after
            page = json_util.loads(get(f"/collection/{name}", **params).text)
            docs = page["docs"]
            if docs:
                target[name].bulk_write([ReplaceOne({"_id": d["_id"]}, d, upsert=True) for d in docs], ordered=False)
                copied += len(docs)
            after = page["next_after"]
            if not after:
                break
        for idx_name, spec in coll["indexes"]:
            if idx_name == "_id_":
                continue
            opts = {k: v for k, v in spec.items() if k not in ("key", "v", "ns")}
            try:
                target[name].create_index([tuple(k) for k in spec["key"]], name=idx_name, **opts)
            except Exception as e:  # noqa: BLE001 — the API recreates its own indexes at startup anyway
                print(f"  note: index {name}.{idx_name}: {e}")
        report.append((name, coll["count"], target[name].count_documents({})))
        print(f"  {name}: copied {copied}")

    photo_problems = []
    if not args.skip_photos:
        import boto3
        from botocore.exceptions import ClientError
        bucket = env("S3_BUCKET")
        s3 = boto3.client("s3", endpoint_url=os.environ.get("S3_ENDPOINT_URL") or None, region_name=os.environ.get("S3_REGION", "auto"),
                          aws_access_key_id=env("S3_ACCESS_KEY_ID"), aws_secret_access_key=env("S3_SECRET_ACCESS_KEY"))
        paths = get("/photo-paths").json()["paths"]
        print(f"Photos referenced: {len(paths)}")

        def copy_one(path):
            try:
                s3.head_object(Bucket=bucket, Key=path)
                return "exists"
            except ClientError:
                pass
            r = s.get(src + "/photo", params={"path": path}, timeout=120)
            if r.status_code == 404:
                return "missing-at-source"
            r.raise_for_status()
            s3.put_object(Bucket=bucket, Key=path, Body=r.content, ContentType=r.headers.get("Content-Type", "image/jpeg"))
            return "copied"

        with ThreadPoolExecutor(8) as pool:
            results = list(pool.map(lambda p: (p, copy_one(p)), paths))
        for state in ("copied", "exists", "missing-at-source"):
            print(f"  photos {state}: {sum(1 for _, st in results if st == state)}")
        photo_problems = [p for p, st in results if st == "missing-at-source"]

    print("\nCollection          source  target")
    bad = False
    for name, src_n, dst_n in report:
        flag = "" if dst_n >= src_n else "  <-- FEWER IN TARGET"
        bad |= dst_n < src_n
        print(f"{name:<18} {src_n:>7} {dst_n:>7}{flag}")
    if photo_problems:
        print(f"\n{len(photo_problems)} photo(s) were already missing in Emergent storage (listed in missing_photos.txt).")
        with open("missing_photos.txt", "w") as f:
            f.write("\n".join(photo_problems))
    if bad:
        sys.exit("\nTarget has fewer documents than source. Do not cut over; re-run (with --fresh during maintenance).")
    print("\nDone. Counts match or exceed source (source counts are estimates taken at the start).")


if __name__ == "__main__":
    main()
