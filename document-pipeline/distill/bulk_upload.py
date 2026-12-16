"""Upload training PDFs straight to S3 so the normal pipeline converts, chunks and indexes them.

Files go under ONE separate training user (not a portal user), one case per researcher:
    users/<training user>/training-<name>/files/<folder>/upload-<hash>-<short name>.pdf
That is the portal's own key layout, so evidence-worker handles them exactly like uploads, and the
per-user isolation keeps them out of every client's search. Each object is tagged
harness-training=true. Names are kept short so the ".pdf" is never cut.

    python distill/bulk_upload.py --manifest ~/harness-papers/training/manifest.csv --dry-run
    python distill/bulk_upload.py --manifest ~/harness-papers/training/manifest.csv
    python eval/check_case.py training-                       # progress

Already-uploaded files are skipped, so it is safe to run again.
"""
import argparse
import csv
import hashlib
import re
import sys
import time
from pathlib import Path

BUCKET = "harnesslaw-prod-evidence"
TRAINING_USER = hashlib.sha256(b"harness-training-data").hexdigest()


def short_name(path, n=60):
    stem = re.sub(r"_W\d+$", "", Path(path).stem)              # drop the OpenAlex ID
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", stem)[:n].strip("-_")
    return f"{stem}.pdf"


def key_for(case, path):
    folder = hashlib.sha256(f"{TRAINING_USER}|{case}".encode()).hexdigest()
    h = hashlib.sha256(f"{TRAINING_USER}|{case}|{Path(path).name}".encode()).hexdigest()[:32]
    return f"users/{TRAINING_USER}/{case}/files/{folder}/upload-{h}-{short_name(path)}"


def plan(manifest):
    jobs = []
    with open(Path(manifest).expanduser(), encoding="utf-8") as f:
        for row in csv.DictReader(f):
            for pdf in sorted((Path(row["folder"]) / "pdfs").glob("*.pdf")):
                jobs.append((row["case"], pdf, key_for(row["case"], pdf)))
    return jobs


def exists(s3, key):
    try:
        s3.head_object(Bucket=BUCKET, Key=key)
        return True
    except s3.exceptions.ClientError:
        return False


def main(argv=None, s3=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--manifest", required=True, help="manifest.csv from collect_papers.py --candidates")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--batch", type=int, default=50, help="pause after this many uploads")
    ap.add_argument("--pause", type=float, default=30, help="seconds to pause between batches")
    args = ap.parse_args(argv)

    jobs = plan(args.manifest)
    cases = sorted({c for c, _, _ in jobs})
    print(f"{len(jobs)} PDFs in {len(cases)} cases, training user {TRAINING_USER[:12]}...")
    if args.dry_run:
        for c, pdf, key in jobs[:3]:
            print(f"  {pdf.name[:50]:50s} -> {key[-90:]}")
        print("Dry run: nothing uploaded.")
        return jobs
    if s3 is None:
        import boto3
        s3 = boto3.client("s3", region_name="us-east-2")
    sent = skipped = 0
    for c, pdf, key in jobs:
        if exists(s3, key):
            skipped += 1
            continue
        s3.upload_file(str(pdf), BUCKET, key, ExtraArgs={"ContentType": "application/pdf",
                                                          "Tagging": "harness-training=true"})
        sent += 1
        print(f"  [{sent + skipped}/{len(jobs)}] {c:30s} {pdf.name[:50]}")
        if sent % args.batch == 0:
            print(f"  ... pause {args.pause:g}s to let the pipeline keep up")
            time.sleep(args.pause)
    print(f"\nUploaded {sent}, already there {skipped}. Track with: python eval/check_case.py training-")
    return jobs


if __name__ == "__main__":
    sys.exit(main() and 0)
