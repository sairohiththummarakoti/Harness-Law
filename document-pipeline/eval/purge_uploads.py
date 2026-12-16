"""Purge test uploads completely: the file in S3, its derived/ files and its chunks in OpenSearch.

Shows what it would delete; nothing is deleted without --yes.

  # everything tagged harness-purge=true for this user (what trace_pipeline.py --pdf uploads)
  python document-pipeline/eval/purge_uploads.py --user-id $U --tagged
  # one folder (case) of this user, uploaded on or after a date
  python document-pipeline/eval/purge_uploads.py --user-id $U --case pipeline-demo --since 2026-12-11
  # then run the same command again with --yes

Files uploaded through the portal also have a record in the portal's database. Delete those in the
portal (it removes the S3 file too) and use this script only for their chunks, or for S3-only uploads.

Safety net: an S3 lifecycle rule deletes objects tagged harness-purge=true after 1 day. That rule
does not touch the vector stores, so run this script to remove the chunks (OpenSearch and S3 Vectors).
"""
import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("OPENSEARCH_ENDPOINT", "https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws")
os.environ.setdefault("EVIDENCE_INDEX", "evidence-chunks")
os.environ.setdefault("VECTOR_STORE", "s3vectors")       # live store; VECTOR_STORE=opensearch for the old one

import boto3  # noqa: E402

import evidence_paths as paths  # noqa: E402
import rag_store  # noqa: E402
import settings  # noqa: E402
import vector_s3  # noqa: E402

BUCKET = "harnesslaw-prod-evidence"
s3 = boto3.client("s3", region_name="us-east-2")


def tags_of(key):
    return {t["Key"]: t["Value"] for t in s3.get_object_tagging(Bucket=BUCKET, Key=key)["TagSet"]}


def select(args):
    keys = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=f"users/{args.user_id}/"):
        for obj in page.get("Contents", []):
            info = paths.parse_upload_key(obj["Key"])
            if not info:
                continue
            if args.case and info["case"] != args.case:
                continue
            if args.since and obj["LastModified"].strftime("%Y-%m-%d") < args.since:
                continue
            if args.tagged and tags_of(obj["Key"]).get("harness-purge") != "true":
                continue
            keys.append((obj["Key"], info, obj["Size"]))
    return keys


def derived_keys(info):
    out = []
    for prefix in (paths.derived_key(info, ""), paths.legacy_derived_key(info, "")):
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=prefix):
            out += [o["Key"] for o in page.get("Contents", [])]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--user-id", required=True)
    ap.add_argument("--key", action="append", default=[], help="exact upload key (repeatable)")
    ap.add_argument("--case", help="only this folder (case)")
    ap.add_argument("--since", help="only uploads on or after YYYY-MM-DD")
    ap.add_argument("--tagged", action="store_true", help="only uploads tagged harness-purge=true")
    ap.add_argument("--yes", action="store_true", help="actually delete")
    args = ap.parse_args()
    if not (args.key or args.case or args.since or args.tagged):
        sys.exit("Choose what to purge: --key, --case, --since and/or --tagged.")

    if args.key:
        targets = []
        for k in args.key:
            info = paths.parse_upload_key(k)
            if not info or info["user_id"] != args.user_id:
                sys.exit(f"Not an upload of this user: {k}")
            targets.append((k, info, s3.head_object(Bucket=BUCKET, Key=k)["ContentLength"]))
    else:
        targets = select(args)
    if not targets:
        print("Nothing matches.")
        return

    use_os = settings.VECTOR_STORE == "opensearch"           # OpenSearch is retired; only if asked for
    os_client = rag_store.client() if use_os else None
    plan = []
    for key, info, size in targets:
        if use_os:
            chunk_ids = rag_store.existing_chunk_ids(info["file_id"], os_client, settings.EVIDENCE_INDEX)
        else:                                             # the worker tags each upload with chunks=N
            n = int(tags_of(key).get("chunks", "0") or 0)
            chunk_ids = [f"{info['file_id']}::{i:04d}" for i in range(n)]
        plan.append((key, info, size, derived_keys(info), chunk_ids))
        print(f"{info['case']:<16} {size / 1e6:6.2f} MB  derived {len(plan[-1][3])}  chunks {len(chunk_ids):3d}  "
              f"{info['file_name'][:60]}")
    print(f"\n{len(plan)} uploads, {sum(len(p[3]) for p in plan)} derived files, "
          f"{sum(len(p[4]) for p in plan)} chunks")
    if not args.yes:
        print("Dry run: nothing deleted. Add --yes to delete.")
        return

    for key, info, _, derived, chunk_ids in plan:
        if use_os and chunk_ids:
            from opensearchpy import helpers
            ok, errors = helpers.bulk(os_client, ({"_op_type": "delete", "_index": settings.EVIDENCE_INDEX,
                                                   "_id": cid} for cid in chunk_ids), raise_on_error=False)
            if errors:
                print(f"! {len(errors)} chunk deletes failed for {info['file_name']}")
        try:                                              # S3 Vectors: keys are <file_id>::0000 ...
            vector_s3.delete_keys([f"{info['file_id']}::{i:04d}" for i in range(max(len(chunk_ids), 1) + 500)])
        except Exception as e:
            print(f"! S3 Vectors delete failed for {info['file_name']}: {e}")
        objs = [{"Key": k} for k in derived] + [{"Key": key}]
        for i in range(0, len(objs), 1000):
            s3.delete_objects(Bucket=BUCKET, Delete={"Objects": objs[i:i + 1000], "Quiet": True})
        print(f"deleted  {info['file_name'][:60]}")
    print("Done.")


if __name__ == "__main__":
    main()
