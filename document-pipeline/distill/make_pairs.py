"""Build the Harness model's training data: chunk -> teacher (Ergo) -> checked JSON -> pair.

    label   send each unit to the teacher, check its JSON, save good pairs
            --task chunk   (default) one chunk -> criterion + facts
            --task article one paper -> article record for the authorship criterion
    review  write a CSV sample of the pairs for a human check (10% by default)
    split   split the pairs by document into train / valid / test JSONL for fine-tuning

Chunks come from the pipeline itself (derived/.../chunks.jsonl in S3, or local copies), so the
model is trained on exactly the text it will get at runtime.

Examples:
    python distill/make_pairs.py label --case keshav-papers --beneficiary "Keshav Kaushik" \\
        --teacher <ergo-model-id> --limit 50
    python distill/make_pairs.py label --task article --case keshav-papers --beneficiary "Keshav Kaushik" \\
        --teacher <ergo-model-id> --limit 10
    python distill/make_pairs.py review --task article
    python distill/make_pairs.py split --task article

Outputs (in --out, default distill/out/<task>/):
    raw.jsonl       every teacher answer, as returned (audit trail)
    pairs.jsonl     checked pairs: {"messages": [...], "meta": {...}}
    rejected.jsonl  chunks whose answer failed a check, with the reason
    summary.json    counts, rejection reasons, criteria, tokens, estimated cost
"""
import argparse
import collections
import csv
import json
import os
import random
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import article  # noqa: E402
import labels  # noqa: E402

BUCKET = os.environ.get("EVIDENCE_BUCKET", "harnesslaw-prod-evidence")
REGION = os.environ.get("AWS_REGION", "us-east-2")
OUT = Path(__file__).resolve().parent / "out"


# ---------------------------------------------------------------- chunk sources

def s3_chunk_files(case=None, user_id=None, bucket=BUCKET):
    """Keys of every derived chunks.jsonl, optionally for one case and/or user."""
    import boto3
    from botocore.config import Config
    s3 = boto3.client("s3", region_name=REGION, config=Config(
        retries={"max_attempts": 10, "mode": "adaptive"}, connect_timeout=10, read_timeout=60))
    prefix = f"derived/users/{user_id}/" if user_id else "derived/users/"
    keys = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        for o in page.get("Contents", []):
            k = o["Key"]
            if not k.endswith("/chunks.jsonl"):
                continue
            parts = k.split("/")  # derived/users/<user>/<case>/files/...
            if case and (len(parts) < 4 or parts[3].lower() != case.lower()):
                continue
            keys.append(k)
    return s3, keys


def read_jsonl(text):
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def furniture_for(chunks, bucket):
    """{doc_id: page header/footer text of pages 1-2} from each upload's docling.json (S3)."""
    import boto3
    s3 = boto3.client("s3", region_name=REGION)
    out = {}
    for doc_id, uri in {c.get("doc_id"): c.get("source_json") for c in chunks if c.get("source_json")}.items():
        try:
            b, k = uri.replace("s3://", "").split("/", 1)
            d = json.loads(s3.get_object(Bucket=b, Key=k)["Body"].read())
            out[doc_id] = article.furniture_text(d)
        except Exception as e:  # noqa: BLE001  (header lines are a bonus, never a blocker)
            print(f"  ! no header/footer for {doc_id}: {type(e).__name__}")
    return out


def s3_read(s3, bucket, key, attempts=5):
    """Read an S3 object, retrying a dropped connection (home Wi-Fi resets) with a short back-off."""
    for i in range(attempts):
        try:
            return s3.get_object(Bucket=bucket, Key=key)["Body"].read().decode("utf-8")
        except Exception as e:  # noqa: BLE001  (ResponseStreamingError, ConnectionReset, timeouts)
            if i == attempts - 1 or "ExpiredToken" in str(e) or "LoginRefreshRequired" in type(e).__name__:
                raise
            print(f"  ! network error reading {key.rsplit('/', 3)[-2]}: {type(e).__name__}; retrying")
            time.sleep(2 * (i + 1))


def load_chunks(args):
    chunks = []
    for path in args.chunks or []:
        chunks += read_jsonl(Path(path).read_text(encoding="utf-8"))
    if args.case or args.user_id:
        s3, keys = s3_chunk_files(args.case, args.user_id, args.bucket)
        print(f"Found {len(keys)} chunk files in s3://{args.bucket}/derived/ "
              f"(case={args.case or 'any'}, user={args.user_id or 'any'})")
        for k in keys:
            try:
                body = s3_read(s3, args.bucket, k)
            except Exception as e:  # noqa: BLE001  (network still down: skip, the next run picks it up)
                if "Expired" in str(e) or "LoginRefresh" in type(e).__name__:
                    raise
                print(f"  ! skipped one paper (network): {type(e).__name__}; run again later to include it")
                continue
            chunks += read_jsonl(body)
    return [c for c in chunks if len((c.get("text") or "").strip()) >= args.min_chars]


# ---------------------------------------------------------------- teacher

def bedrock_teacher(model_id, region, max_tokens, system=labels.TEACHER_PROMPT):
    import boto3
    from botocore.config import Config
    client = boto3.client("bedrock-runtime", region_name=region,
                          config=Config(retries={"max_attempts": 8, "mode": "adaptive"}, read_timeout=120))

    config = {"maxTokens": max_tokens, "temperature": 0.0}

    def ask(message):
        kwargs = dict(modelId=model_id, system=[{"text": system}],
                      messages=[{"role": "user", "content": [{"text": message}]}])
        try:
            resp = client.converse(**kwargs, inferenceConfig=dict(config))
        except client.exceptions.ValidationException as e:
            if "temperature" not in str(e):
                raise
            config.pop("temperature", None)          # some models (e.g. Ergo) fix their own sampling
            resp = client.converse(**kwargs, inferenceConfig=dict(config))
        # reasoning models may return reasoningContent blocks: keep only the answer text
        text = "".join(p.get("text", "") for p in resp["output"]["message"]["content"])
        usage = dict(resp.get("usage", {}))
        usage["stopReason"] = resp.get("stopReason")        # "max_tokens" = answer cut off
        return text, usage
    return ask


def done_ids(out):
    ids = set()
    for name in ("pairs.jsonl", "rejected.jsonl"):
        p = out / name
        if p.exists():
            for row in read_jsonl(p.read_text(encoding="utf-8")):
                ids.add(row["meta"]["id"])
    return ids


def units_for(task, chunks, beneficiary, known_index=None, furniture=None):
    """What one teacher call covers: a chunk, or a whole paper (all chunks of one doc_id)."""
    if task == "chunk":
        return [{"id": c.get("chunk_id"), "doc_id": c.get("doc_id"), "file_name": c.get("file_name"),
                 "pages": c.get("pages"), "message": labels.teacher_message(c, beneficiary),
                 "check": (lambda parsed, c=c: labels.check(parsed, c)),
                 "example": (lambda lab, c=c: labels.to_example(c, lab, beneficiary))} for c in chunks]
    papers = collections.defaultdict(list)
    for c in chunks:
        papers[c.get("doc_id")].append(c)
    units = []
    for doc_id, chs in papers.items():
        text = article.paper_text(chs, furniture=(furniture or {}).get(doc_id, ""))
        units.append({"id": doc_id, "doc_id": doc_id, "file_name": chs[0].get("file_name"), "pages": None,
                      "message": article.message(text, beneficiary),
                      "check": (lambda parsed, t=text: article.check(parsed, t, beneficiary, known_index)),
                      "example": (lambda lab, t=text: article.to_example(t, lab, beneficiary))})
    return units


def label_one(ask, unit):
    t0 = time.time()
    raw, usage = ask(unit["message"])
    label, reason = unit["check"](labels.parse(raw))
    return raw, usage, label, reason, time.time() - t0


def cmd_label(args, ask=None):
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    chunks = load_chunks(args)
    known = article.load_known(Path(args.metadata).expanduser()) if args.metadata else None
    if known:
        print(f"Cross-checking DOI and year against {len(known)} OpenAlex records in {args.metadata}")
    furniture = furniture_for(chunks, args.bucket) if args.task == "article" and not args.chunks else None
    units = units_for(args.task, chunks, args.beneficiary, known, furniture)
    if args.retry_rejected and (out / "rejected.jsonl").exists():
        n = sum(1 for _ in open(out / "rejected.jsonl", encoding="utf-8"))
        (out / "rejected.jsonl").rename(out / "rejected.previous.jsonl")   # kept for reference
        print(f"Retrying {n} previously rejected units (old file: rejected.previous.jsonl)")
    seen = done_ids(out)
    todo = [u for u in units if u["id"] not in seen]
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(chunks)} chunks with >= {args.min_chars} characters -> {len(units)} {args.task} units; "
          f"{len(seen)} already done; labelling {len(todo)}")
    if not todo:
        return summarize(out, args)
    if ask is None:
        if not args.teacher:
            sys.exit("Set --teacher (or TEACHER_MODEL_ID) to the Bedrock model ID of the teacher.")
        system = labels.TEACHER_PROMPT if args.task == "chunk" else article.TEACHER_PROMPT
        ask = bedrock_teacher(args.teacher, args.region, args.max_tokens, system)

    lock = threading.Lock()
    files = {n: open(out / f"{n}.jsonl", "a", encoding="utf-8") for n in ("raw", "pairs", "rejected")}
    ok = bad = 0
    started = time.time()
    try:
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures = {pool.submit(label_one, ask, u): u for u in todo}
            for i, fut in enumerate(as_completed(futures), 1):
                u = futures[fut]
                cid = u["id"]
                try:
                    raw, usage, label, reason, secs = fut.result()
                except Exception as e:  # noqa: BLE001  (a failed call is recorded, the run goes on)
                    raw, usage, label, reason, secs = None, {}, None, f"call_failed:{type(e).__name__}: {e}"[:300], 0.0
                meta = {"id": cid, "task": args.task, "doc_id": u["doc_id"], "file_name": u["file_name"],
                        "pages": u["pages"], "teacher": args.teacher, "usage": usage, "seconds": round(secs, 2)}
                with lock:
                    files["raw"].write(json.dumps({"id": cid, "raw": raw, "usage": usage}, ensure_ascii=False) + "\n")
                    if label is not None:
                        ok += 1
                        row = u["example"](label)
                        row["meta"] = meta
                        files["pairs"].write(json.dumps(row, ensure_ascii=False) + "\n")
                    else:
                        bad += 1
                        files["rejected"].write(json.dumps({"id": cid, "reason": reason, "meta": meta,
                                                            "raw": raw}, ensure_ascii=False) + "\n")
                    for f in files.values():
                        f.flush()
                if i % 10 == 0 or i == len(todo):
                    print(f"  {i}/{len(todo)}  kept {ok}  rejected {bad}  ({time.time() - started:.0f}s)")
    finally:
        for f in files.values():
            f.close()
    return summarize(out, args)


def label_manifest(args):
    """One label run per researcher (case), all into the same output folder."""
    with open(Path(args.manifest).expanduser(), encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    s = None
    for i, row in enumerate(rows, 1):
        print(f"\n===== [{i}/{len(rows)}] {row['case']}  ({row['beneficiary']})")
        args.case, args.beneficiary = row["case"], row["beneficiary"]
        papers = Path(row["folder"]) / "papers.csv"
        args.metadata = str(papers) if papers.exists() else None
        s = cmd_label(args)
        args.retry_rejected = False            # retry once per run, not once per case
    return s


def summarize(out, args):
    pairs = read_jsonl((out / "pairs.jsonl").read_text(encoding="utf-8")) if (out / "pairs.jsonl").exists() else []
    rejected = read_jsonl((out / "rejected.jsonl").read_text(encoding="utf-8")) if (out / "rejected.jsonl").exists() else []
    tin = tout = 0
    for row in pairs + rejected:
        u = row["meta"].get("usage") or {}
        tin += u.get("inputTokens", 0) + u.get("cacheReadInputTokens", 0) + u.get("cacheWriteInputTokens", 0)
        tout += u.get("outputTokens", 0)
    key = "criterion" if args.task == "chunk" else "publication_type"
    crit = collections.Counter(json.loads(p["messages"][-1]["content"])[key] for p in pairs)
    reasons = collections.Counter(r["reason"].split(":")[0] for r in rejected)
    total = len(pairs) + len(rejected)
    s = {
        "task": args.task,
        "units_labelled": total,
        "kept": len(pairs),
        "rejected": len(rejected),
        "kept_pct": round(100 * len(pairs) / total, 1) if total else 0,
        "rejection_reasons": dict(reasons.most_common()),
        ("criteria" if args.task == "chunk" else "publication_types"): dict(crit.most_common()),
        "documents": len({p["meta"]["doc_id"] for p in pairs}),
        "input_tokens": tin,
        "output_tokens": tout,
        "est_cost_usd": round(tin / 1e6 * args.price_in + tout / 1e6 * args.price_out, 4),
        "price_per_million_assumed": {"input": args.price_in, "output": args.price_out},
    }
    (out / "summary.json").write_text(json.dumps(s, indent=2))
    print(json.dumps(s, indent=2))
    return s


# ---------------------------------------------------------------- review and split

def cmd_show(args):
    """Print exactly what the teacher gets for papers whose file name contains --match."""
    chunks = load_chunks(args)
    furniture = furniture_for(chunks, args.bucket) if not args.chunks else {}
    papers = collections.defaultdict(list)
    for c in chunks:
        papers[c.get("doc_id")].append(c)
    for doc_id, chs in papers.items():
        name = chs[0].get("file_name") or ""
        if args.match.lower() not in name.lower():
            continue
        heads = sorted({" > ".join(c.get("headings") or []) for c in chs})
        print(f"\n######## {name}  ({len(chs)} chunks)")
        print(f"header/footer lines found: {len((furniture.get(doc_id) or '').splitlines())}")
        print("chunk headings:", " | ".join(h[:40] for h in heads)[:1500])
        print("-------- teacher input --------")
        print(article.paper_text(chs, furniture=furniture.get(doc_id, "")))


def cmd_review(args):
    out = Path(args.out)
    pairs = read_jsonl((out / "pairs.jsonl").read_text(encoding="utf-8"))
    rnd = random.Random(args.seed)
    n = max(1, round(len(pairs) * args.share))
    sample = rnd.sample(pairs, min(n, len(pairs)))
    path = out / "review.csv"
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["id", "file_name", "pages", "input_text", "label", "details", "correct (y/n)", "note"])
        for p in sample:
            label = json.loads(p["messages"][-1]["content"])
            if args.task == "chunk":
                head = label["criterion"]
                details = "\n".join(f"{x['type']}: {x['value']}  <- \"{x['quote']}\"" for x in label["facts"])
            else:
                head = label["publication_type"]
                details = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in label.items() if k != "quotes")
            w.writerow([p["meta"]["id"], p["meta"]["file_name"], p["meta"]["pages"],
                        p["messages"][1]["content"][:3000], head, details, "", ""])
    print(f"Wrote {len(sample)} of {len(pairs)} pairs to {path}. Fill in 'correct (y/n)'.")


def cmd_split(args):
    out = Path(args.out)
    pairs = read_jsonl((out / "pairs.jsonl").read_text(encoding="utf-8"))
    docs = sorted({p["meta"]["doc_id"] for p in pairs})
    random.Random(args.seed).shuffle(docs)
    n_valid = max(1, round(len(docs) * 0.1)) if len(docs) >= 3 else 0
    n_test = max(1, round(len(docs) * 0.1)) if len(docs) >= 3 else 0
    split_of = {d: "test" for d in docs[:n_test]}
    split_of.update({d: "valid" for d in docs[n_test:n_test + n_valid]})
    groups = collections.defaultdict(list)
    for p in pairs:
        groups[split_of.get(p["meta"]["doc_id"], "train")].append(p)

    # Too many "none" examples teach the model to say "none"; cap their share in train only.
    train = groups["train"]
    none = [p for p in train if args.task == "chunk"
            and json.loads(p["messages"][-1]["content"])["criterion"] == "none"]
    rest = [p for p in train if p not in none]
    cap = int(args.max_none * len(rest) / (1 - args.max_none)) if args.max_none < 1 else len(none)
    rnd = random.Random(args.seed)
    if len(none) > cap:
        none = rnd.sample(none, cap)
    groups["train"] = rest + none
    rnd.shuffle(groups["train"])

    data = out / "data"
    data.mkdir(exist_ok=True)
    for name in ("train", "valid", "test"):
        with open(data / f"{name}.jsonl", "w", encoding="utf-8") as f:
            for p in groups[name]:
                f.write(json.dumps({"messages": p["messages"]}, ensure_ascii=False) + "\n")
    meta = {name: {"examples": len(groups[name]),
                   "documents": len({p["meta"]["doc_id"] for p in groups[name]})} for name in ("train", "valid", "test")}
    (data / "split.json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta, indent=2))
    print(f"Training files in {data}/ (train.jsonl, valid.jsonl, test.jsonl)")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    lab = sub.add_parser("label", help="send chunks to the teacher and save checked pairs")
    lab.add_argument("--case", help="evidence folder (case) name in the portal, e.g. keshav-papers")
    lab.add_argument("--user-id", help="only this portal user (sha256 id)")
    lab.add_argument("--chunks", nargs="*", help="local chunks.jsonl files instead of / as well as S3")
    lab.add_argument("--bucket", default=BUCKET)
    lab.add_argument("--beneficiary", default="", help="the applicant's name, e.g. 'Keshav Kaushik'")
    lab.add_argument("--teacher", default=os.environ.get("TEACHER_MODEL_ID"), help="Bedrock model ID of the teacher")
    lab.add_argument("--region", default=REGION)
    lab.add_argument("--metadata", help="papers.csv from collect_papers.py: reject DOI/year that conflict with OpenAlex")
    lab.add_argument("--manifest", help="manifest.csv from collect_papers.py --candidates: label every case "
                     "with its own beneficiary and papers.csv")
    lab.add_argument("--retry-rejected", action="store_true", help="label rejected units again (after a fix)")
    lab.add_argument("--limit", type=int, default=0, help="label at most N new chunks (pilot: 50)")
    lab.add_argument("--workers", type=int, default=4)
    lab.add_argument("--min-chars", type=int, default=200, help="skip chunks shorter than this")
    lab.add_argument("--max-tokens", type=int, default=1500)
    lab.add_argument("--price-in", type=float, default=1.0, help="USD per million input tokens (unconfirmed)")
    lab.add_argument("--price-out", type=float, default=3.0, help="USD per million output tokens (unconfirmed)")

    show = sub.add_parser("show", help="print the teacher input for matching papers")
    show.add_argument("--match", required=True, help="part of the file name, e.g. BTH")
    show.add_argument("--case")
    show.add_argument("--user-id")
    show.add_argument("--chunks", nargs="*")
    show.add_argument("--bucket", default=BUCKET)
    show.add_argument("--min-chars", type=int, default=200)

    rev = sub.add_parser("review", help="CSV sample for a human check")
    rev.add_argument("--share", type=float, default=0.1)

    spl = sub.add_parser("split", help="train / valid / test files, split by document")
    spl.add_argument("--max-none", type=float, default=0.3, help="max share of 'none' examples in train")

    for p in (lab, rev, spl, show):
        p.add_argument("--task", choices=["chunk", "article"], default="chunk")
        p.add_argument("--out", help="output folder (default distill/out/<task>)")
        p.add_argument("--seed", type=int, default=7)
    args = ap.parse_args(argv)
    args.out = args.out or str(OUT / args.task)
    if args.cmd == "label" and args.manifest:
        return label_manifest(args)
    if args.cmd == "label" and not (args.case or args.user_id or args.chunks):
        ap.error("give --case, --user-id, --chunks or --manifest")
    return {"label": cmd_label, "review": cmd_review, "split": cmd_split, "show": cmd_show}[args.cmd](args)


if __name__ == "__main__":
    main()
