"""S3 Vectors trial next to OpenSearch (nothing in the live pipeline changes).

  setup    create the vector bucket and index (once)
  load     copy a user's (or --user-id all: every user's) indexed chunks (from chunks.jsonl) into S3 Vectors, timing the
           Titan embedding and the S3 Vectors write per file (OpenSearch write times: see the pipeline trace)
  compare  ask the same questions against both stores: search time and how many of the top-k chunks match

  python document-pipeline/eval/s3vectors_trial.py setup
  python document-pipeline/eval/s3vectors_trial.py load --user-id $U --case leena
  python document-pipeline/eval/s3vectors_trial.py compare --user-id $U --case leena \
      --set document-pipeline/eval/golden_set_leena.jsonl
  # RAGAS on S3 Vectors: the same run_eval.py command with VECTOR_STORE=s3vectors in front
  VECTOR_STORE=s3vectors python document-pipeline/eval/run_eval.py --user-id $U --case leena ...
  # backfill every user's documents (before switching the live system to S3 Vectors)
  python document-pipeline/eval/s3vectors_trial.py load --user-id all
  # remove the trial
  python document-pipeline/eval/s3vectors_trial.py delete
"""
import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("OPENSEARCH_ENDPOINT", "https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws")
os.environ.setdefault("EVIDENCE_INDEX", "evidence-chunks")

import boto3  # noqa: E402

import evidence_paths as paths  # noqa: E402
import rag_store  # noqa: E402
import settings  # noqa: E402
import vector_s3  # noqa: E402

BUCKET = "harnesslaw-prod-evidence"
s3 = boto3.client("s3", region_name="us-east-2")


def read_chunks(info):
    for key in (paths.derived_key(info, "chunks.jsonl"), paths.legacy_derived_key(info, "chunks.jsonl")):
        try:
            raw = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")
            return [json.loads(line) for line in raw.splitlines() if line.strip()]
        except s3.exceptions.NoSuchKey:
            continue
    return None


def uploads(user_id, case=None):
    prefix = "users/" if user_id == "all" else f"users/{user_id}/"
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=prefix):
        for obj in page.get("Contents", []):
            info = paths.parse_upload_key(obj["Key"])
            if info and (not case or info["case"] == case):
                yield obj["Key"], info


def cmd_setup(args):
    created = vector_s3.create_bucket_and_index()
    print("created: " + (", ".join(created) if created else "nothing (already exists)"))
    print(f"bucket {settings.S3V_BUCKET}, index {settings.S3V_INDEX}, {settings.EMBED_DIMENSIONS} dims, cosine")


def cmd_load(args):
    rows = []
    for key, info in uploads(args.user_id, args.case):
        chunks = [c for c in (read_chunks(info) or []) if (c.get("text") or "").strip()]
        if not chunks:
            continue
        t0 = time.time()
        vectors = rag_store.embed_many([c["text"] for c in chunks])
        t1 = time.time()
        vector_s3.put_chunks(chunks, vectors)
        t2 = time.time()
        rows.append((info["file_name"], len(chunks), t1 - t0, t2 - t1))
        print(f"  {info['case']:<14} {len(chunks):4d} chunks  embed {t1 - t0:5.2f}s  "
              f"S3 Vectors write {t2 - t1:5.2f}s  {info['file_name'][:50]}", flush=True)
    if not rows:
        print("No indexed uploads with chunks.jsonl found for that user/case.")
        return
    print(f"\n{len(rows)} files, {sum(r[1] for r in rows)} chunks. "
          f"S3 Vectors write: avg {statistics.mean(r[3] for r in rows):.2f}s per file, "
          f"max {max(r[3] for r in rows):.2f}s")


def questions(args):
    if args.set:
        return [json.loads(line)["question"] for line in open(args.set) if line.strip()]
    return args.question


def cmd_compare(args):
    qs = questions(args)
    if not qs:
        sys.exit("Give --set or --question.")
    os_client = rag_store.client()
    rows = []
    print(f"{'':4} {'OpenSearch':>11} {'S3 Vectors':>11} {'same top-k':>11}  question")
    for i, q in enumerate(qs, 1):
        vec = rag_store.embed(q)
        flt = rag_store.search_filter(None, True, [args.user_id], args.case)
        t0 = time.time()
        resp = os_client.search(index=settings.EVIDENCE_INDEX, body={
            "size": args.k, "_source": ["chunk_id"],
            "query": {"knn": {rag_store.VECTOR_FIELD: {"vector": vec, "k": args.k, **({"filter": flt} if flt else {})}}}})
        t1 = time.time()
        s3_hits = vector_s3.query(vec, args.k, include_back_matter=True, user_ids=[args.user_id], case=args.case)
        t2 = time.time()
        os_ids = [h["_source"]["chunk_id"] for h in resp["hits"]["hits"]]
        s3_ids = [h["chunk_id"] for h in s3_hits]
        same = len(set(os_ids) & set(s3_ids))
        rows.append((t1 - t0, t2 - t1, same, len(os_ids)))
        print(f"{i:4} {t1 - t0:10.2f}s {t2 - t1:10.2f}s {same:6d}/{len(os_ids):<4}  {q[:60]}", flush=True)
    os_t, s3_t = [r[0] for r in rows], [r[1] for r in rows]
    print(f"\nsearch time  OpenSearch: median {statistics.median(os_t):.2f}s, max {max(os_t):.2f}s   "
          f"S3 Vectors: median {statistics.median(s3_t):.2f}s, max {max(s3_t):.2f}s")
    print(f"same chunks in top-{args.k}: {sum(r[2] for r in rows)}/{sum(r[3] for r in rows)}")


def cmd_delete(args):
    try:
        vector_s3.client().delete_index(vectorBucketName=settings.S3V_BUCKET, indexName=settings.S3V_INDEX)
    except Exception as e:
        print(f"index: {e}")
    try:
        vector_s3.client().delete_vector_bucket(vectorBucketName=settings.S3V_BUCKET)
    except Exception as e:
        print(f"bucket: {e}")
    print("deleted the S3 Vectors trial bucket and index")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup")
    sub.add_parser("delete")
    load = sub.add_parser("load")
    load.add_argument("--user-id", required=True)
    load.add_argument("--case")
    cmp_ = sub.add_parser("compare")
    cmp_.add_argument("--user-id", required=True)
    cmp_.add_argument("--case")
    cmp_.add_argument("--set")
    cmp_.add_argument("--question", action="append", default=[])
    cmp_.add_argument("--k", type=int, default=6)
    args = ap.parse_args()
    {"setup": cmd_setup, "load": cmd_load, "compare": cmd_compare, "delete": cmd_delete}[args.cmd](args)


if __name__ == "__main__":
    main()
