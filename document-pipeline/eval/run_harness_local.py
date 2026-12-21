"""Run the Harness job's read -> sort -> build steps on one case from your laptop, with and without the
folder clean-up (HARNESS_CONTEXT v1 / v2), and compare.

Read-only in AWS: lists and reads the case's chunks.jsonl from S3 and calls the Harness model on Bedrock.
It writes nothing to S3 and nothing to the portal; each PDF is saved on your laptop, so use only cases
with public papers, fictional documents or your own test uploads, never client files.

  python eval/run_harness_local.py --owner <64-hex user id> --case <case folder> [--beneficiary "Name"]
  options: --modes v1,v2   --limit 20 (documents)   --no-pdf
"""
import argparse
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE.parent / "distill"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
V2_ARN = "arn:aws:bedrock:us-east-2:802651590851:imported-model/g2487n68crgo"

import context_manager  # noqa: E402
import evidence_document as ed  # noqa: E402
import harness_job  # noqa: E402


def short(text, n=60):
    text = " ".join(str(text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def describe(r):
    if r["kind"] == "article":
        return f"article: {short(r['rec'].get('title'), 50)}"
    if r["kind"] == "evidence":
        return f"{r['rec'].get('criterion')}: {short(r['rec'].get('title') or r['rec'].get('summary'), 45)}"
    return f"not used: {short(r.get('note') or r.get('reason'), 50)}"


def run_mode(mode, papers, sources, args, student, classifier):
    started = time.time()
    skipped, drops = {}, {}
    if mode == "v2":
        originals = papers
        papers, notes, drops = context_manager.clean_folder(papers)
        skipped = {d: (originals[d], n) for d, n in notes.items()}

    def one(item):
        doc_id, chunks = item
        return harness_job.read_document(doc_id, chunks, beneficiary=args.beneficiary, student=student,
                                         teacher=None, classifier=classifier, openalex=harness_job.openalex_retracted,
                                         furniture_text=harness_job.furniture(args.bucket, sources[doc_id]))

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(one, papers.items()))
    results += [harness_job.skipped_result(d, c, n) for d, (c, n) in skipped.items()]
    seconds = time.time() - started

    print(f"\n[{mode}] {len(results)} documents, {len(papers)} sent to the model, {seconds:.0f} s"
          + (f"   chunks dropped {drops}   documents skipped {len(skipped)}" if mode == "v2" else ""))
    for r in sorted(results, key=lambda r: r["file_name"]):
        print(f"   {short(r['file_name'], 55):<57}{describe(r)}")
    sections, others, supporting, not_used = ed.build(results, args.beneficiary)
    print(f"[{mode}] sections {({c: len(v) for c, v in sections.items()})}  other {len(others)}  "
          f"supporting {len(supporting)}  not used {len(not_used)}")
    if not args.no_pdf and (sections or others or supporting):
        out = f"harness-local-{args.case}-{mode}.pdf"
        pages, _, _ = ed.make_pdf(sections, others, supporting, not_used, args.beneficiary, args.case, out)
        print(f"[{mode}] PDF: {out} ({pages} pages)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--owner", required=True, help="64-hex user id (the users/<id>/ folder)")
    ap.add_argument("--case", required=True, help="case folder under derived/users/<owner>/")
    ap.add_argument("--beneficiary", default="")
    ap.add_argument("--bucket", default="harnesslaw-prod-evidence")
    ap.add_argument("--model-arn", default=os.environ.get("HARNESS_MODEL_ARN", V2_ARN))
    ap.add_argument("--modes", default="v1,v2")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--no-pdf", action="store_true")
    args = ap.parse_args()

    papers, sources = harness_job.folder_chunks(args.bucket, args.owner, [], prefix=args.case)
    if args.limit:
        papers = dict(list(papers.items())[: args.limit])
    print(f"{len(papers)} processed documents in {args.case}")
    if not papers:
        sys.exit("nothing to read: check --owner and --case")
    print("waking the Harness model (first call can take 2-3 minutes if it is cold) ...")
    print(harness_job.keep_warm(args.model_arn))
    student = harness_job.harness_model(args.model_arn)
    classifier = lambda m: (student("classify", m), {})  # noqa: E731
    for mode in args.modes.split(","):
        run_mode(mode.strip(), dict(papers), sources, args, student, classifier)
    parts, untrained = harness_job.prompt_summary(student)
    print(f"\nprompts used: {parts}   " + (f"NOT AS TRAINED: {untrained}" if untrained else "all as trained"))


if __name__ == "__main__":
    main()
