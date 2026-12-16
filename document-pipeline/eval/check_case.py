"""Status and timing of every upload in one portal folder (case).

    python eval/check_case.py keshav        # any case whose name contains "keshav"

For each upload: pipeline status, chunks, and times from the worker's timings.json:
  wait   = upload finished in S3 -> worker started (queue + Lambda start)
  worker = worker start -> end (convert, chunk, embed, index)
  total  = upload finished -> indexed
"""
import json
import sys

import boto3

BUCKET = "harnesslaw-prod-evidence"
s3 = boto3.client("s3", region_name="us-east-2")


def main(match):
    uploads = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix="users/"):
        for o in page.get("Contents", []):
            parts = o["Key"].split("/")
            # users/<user>/<case>/files/<folder>/upload-<hash>-<name>
            if len(parts) == 6 and parts[3] == "files" and match.lower() in parts[2].lower():
                uploads.append(o)
    if not uploads:
        sys.exit(f"No uploads in a case containing '{match}'.")
    print(f"{len(uploads)} uploads in case '{uploads[0]['Key'].split('/')[2]}'\n")
    print(f"{'status':10s} {'chunks':>6s} {'pages':>5s} {'type':8s} {'wait':>6s} {'worker':>7s} {'total':>6s}  file")
    first_upload, last_done, rows = None, None, []
    for o in sorted(uploads, key=lambda o: o["LastModified"]):
        key = o["Key"]
        tags = {t["Key"]: t["Value"] for t in s3.get_object_tagging(Bucket=BUCKET, Key=key)["TagSet"]}
        folder, name = key.rsplit("/", 1)
        upload_id = "-".join(name.split("-")[:2])                    # upload-<hash>
        tkey = f"derived/{folder}/{upload_id}/timings.json"
        up = o["LastModified"].timestamp()
        first_upload = up if first_upload is None else min(first_upload, up)
        try:
            t = json.loads(s3.get_object(Bucket=BUCKET, Key=tkey)["Body"].read())
        except s3.exceptions.NoSuchKey:
            t = None
        status = tags.get("pipeline-status", "pending")
        if t:
            wait, work, total = t["worker_start"] - up, t["worker_end"] - t["worker_start"], t["worker_end"] - up
            last_done = max(last_done or 0, t["worker_end"])
            cls = next((s for s in t["steps"] if s.get("step") == "classify"), {})
            pages = sum(cls.get(k, 0) for k in ("text_pages", "scanned_pages", "empty_pages")) or ""
            route = cls.get("pdf_type", "")
            print(f"{status:10s} {tags.get('chunks', ''):>6s} {str(pages):>5s} {str(route)[:8]:8s} "
                  f"{wait:5.1f}s {work:6.1f}s {total:5.1f}s  {name.split('-', 2)[-1][:60]}")
        else:
            print(f"{status:10s} {tags.get('chunks', ''):>6s} {'':>5s} {'':8s} {'':>6s} {'':>7s} {'':>6s}  "
                  f"{name.split('-', 2)[-1][:60]}  ({tags.get('pipeline-reason', 'no timings yet')[:40]})")
    if last_done:
        print(f"\nFirst upload landed -> last document indexed: {last_done - first_upload:.1f}s")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "keshav")
