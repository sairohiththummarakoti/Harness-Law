"""One document, end to end, in ONE Phoenix trace: upload -> SQS -> evidence-worker -> question -> answer.

The real production path runs: the file goes to S3, SQS hands it to the evidence-worker Lambda,
Docling converts it, it is chunked, Titan embeds the chunks and OpenSearch indexes them. The worker
saves the start and end of every step to derived/upload-<hash>/timings.json. This script waits
for the worker, reads those times and draws them in Phoenix with their real timestamps; then it
asks your question(s) live (Titan embeds the question, OpenSearch finds the nearest chunks,
Qwen3 writes the answer) as part of the same trace.

  document_pipeline                                   (whole run)
    1. upload to S3
    2. SQS queue -> Lambda start
    3. evidence-worker (Lambda)
         3.1 download from S3      3.2 Docling convert (layout, OCR, tables)
         3.3 save document.txt     3.4 save docling.json
         3.5 chunk                 3.6 save chunks.jsonl
         3.7 Titan V2 embeddings   3.8 OpenSearch index
    4. question: ...
         4.1 Titan V2: embed question   4.2 OpenSearch k-NN search   4.3 Qwen3: answer

Usage (Phoenix running: `phoenix serve`, UI at http://localhost:6006; AWS_PROFILE=harness):
  # upload a file and trace it (the script does the upload; the file does NOT show in the portal list)
  python document-pipeline/eval/trace_pipeline.py --user-id $U --pdf ~/Downloads/file.pdf \
      --question "Which magazine featured Arjun Mehra and when?"
  # trace the newest file you uploaded in the portal (after the worker has the timing update)
  python document-pipeline/eval/trace_pipeline.py --user-id $U --latest --question "..."
"""
import argparse
import hashlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("OPENSEARCH_ENDPOINT", "https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws")
os.environ.setdefault("EVIDENCE_INDEX", "evidence-chunks")
os.environ.setdefault("VECTOR_STORE", "s3vectors")       # live store; VECTOR_STORE=opensearch for the old one

import boto3  # noqa: E402

import ask_api  # noqa: E402
import evidence_paths as paths  # noqa: E402
import rag_answer  # noqa: E402
import rag_store  # noqa: E402
import settings  # noqa: E402

BUCKET = "harnesslaw-prod-evidence"
KIND = "openinference.span.kind"

# worker step -> (label, Phoenix span kind)
STEP_LABELS = {
    "download": ("download from S3", "CHAIN"),
    "classify": ("PyMuPDF: classify pages (text / scanned)", "CHAIN"),
    "textract": ("AWS Textract: read the scanned pages (in parallel with Docling)", "CHAIN"),
    "docling_part": ("Docling part", "CHAIN"),
    "docling_load": ("load Docling models (cold start)", "CHAIN"),
    "docling_convert": ("Docling convert: PDF -> document (layout, OCR, tables)", "CHAIN"),
    "write_txt": ("save document.txt (readable text)", "CHAIN"),
    "write_json": ("save docling.json (structured document)", "CHAIN"),
    "chunk": ("chunk: HybridChunker, 1000 tokens + 100 overlap", "CHAIN"),
    "write_jsonl": ("save chunks.jsonl", "CHAIN"),
    "embed": ("Titan V2: embed chunks", "EMBEDDING"),
    "index": ("Vector store: index vectors", "CHAIN"),
}

s3 = boto3.client("s3", region_name="us-east-2")


def ns(t):
    return int(t * 1e9)


# ---------- tracing ----------

def setup_tracer(endpoint, project):
    from phoenix.otel import register
    provider = register(project_name=project, endpoint=endpoint, batch=False, verbose=False)
    return provider, provider.get_tracer("harness-pipeline-trace")


def add_span(tracer, name, parent, start, end, kind="CHAIN", attrs=None):
    """A finished span with explicit start/end times, as a child of parent."""
    from opentelemetry import trace
    ctx = trace.set_span_in_context(parent) if parent is not None else None
    span = tracer.start_span(name, context=ctx, start_time=ns(start))
    span.set_attribute(KIND, kind)
    for k, v in (attrs or {}).items():
        if v is not None:
            span.set_attribute(k, v if isinstance(v, (str, bool, int, float)) else json.dumps(v))
    span.end(end_time=ns(max(end, start)))
    return span


def open_span(tracer, name, parent, start, kind="CHAIN"):
    from opentelemetry import trace
    ctx = trace.set_span_in_context(parent) if parent is not None else None
    span = tracer.start_span(name, context=ctx, start_time=ns(start))
    span.set_attribute(KIND, kind)
    return span


# ---------- S3 side ----------

def upload(pdf, user_id, case, purge=True):
    """Upload like the portal does (same key layout), so the evidence-worker picks it up."""
    pdf = Path(pdf).expanduser()
    name = pdf.name.replace("/", "_")
    folder_id = hashlib.sha256(f"{user_id}|{case}|trace-demo".encode()).hexdigest()
    file_hash = hashlib.sha256(f"{user_id}|{case}|{name}|{time.time()}".encode()).hexdigest()
    key = f"users/{user_id}/{case}/files/{folder_id}/upload-{file_hash}-{name}"
    t0 = time.time()
    extra = {"ContentType": "application/pdf"}
    if purge:
        extra["Tagging"] = "harness-purge=true"     # deleted by the S3 lifecycle rule after 1 day
    s3.upload_file(str(pdf), BUCKET, key, ExtraArgs=extra)
    return key, t0, time.time(), pdf.stat().st_size


def latest_upload(user_id):
    newest = None
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=f"users/{user_id}/"):
        for obj in page.get("Contents", []):
            if paths.parse_upload_key(obj["Key"]) and (newest is None or obj["LastModified"] > newest["LastModified"]):
                newest = obj
    if newest is None:
        sys.exit(f"No uploads found under users/{user_id}/")
    return newest


def status_of(key):
    tags = s3.get_object_tagging(Bucket=BUCKET, Key=key)["TagSet"]
    return {t["Key"]: t["Value"] for t in tags}


def wait_for_worker(key, since, timeout):
    last = None
    while True:
        tags = status_of(key)
        status = tags.get("pipeline-status", "queued")
        if status != last:
            print(f"  {time.time() - since:6.1f}s  {status}", flush=True)
            last = status
        if status in ("indexed", "failed", "unsupported"):
            return tags
        if time.time() - since > timeout:
            sys.exit(f"Still '{status}' after {timeout}s; check the evidence-worker logs.")
        time.sleep(2)


def read_derived(info, name):
    for key in (paths.derived_key(info, name), paths.legacy_derived_key(info, name)):
        try:
            return s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")
        except s3.exceptions.NoSuchKey:
            continue
    return None


def step_outputs(info, max_chars=60000):
    """What each step produced, shown as the span's output in Phoenix."""
    out = {}
    text = read_derived(info, "document.txt")
    if text is not None:
        out["write_txt"] = (text[:max_chars], "text/plain")
        out["docling_convert"] = (f"{len(text):,} characters of text extracted", "text/plain")
    raw = read_derived(info, "chunks.jsonl")
    if raw:
        chunks = [json.loads(line) for line in raw.splitlines() if line.strip()]
        view = [{"chunk_id": c.get("chunk_id"), "pages": c.get("pages"), "headings": c.get("headings"),
                 "token_count": c.get("token_count"), "overlap_tokens": c.get("overlap_tokens"),
                 "text": c.get("text")} for c in chunks]
        out["chunk"] = (json.dumps(view, ensure_ascii=False, indent=2)[:max_chars], "application/json")
        out["write_jsonl"] = (raw[:max_chars], "text/plain")
        out["embed"] = (f"{len(chunks)} chunks -> {len(chunks)} vectors x {settings.EMBED_DIMENSIONS} numbers "
                        f"({settings.EMBED_MODEL_ID})", "text/plain")
        out["index"] = (json.dumps({"index": settings.EVIDENCE_INDEX,
                                    "documents": [c.get("chunk_id") for c in chunks]}, indent=2), "application/json")
    return out


def read_timings(info):
    raw = read_derived(info, "timings.json")
    return json.loads(raw) if raw else None


# ---------- question side (same calls as rag-ask) ----------

def ask(tracer, parent, question, user_id, info, k, scope):
    t0 = time.time()
    vector = rag_store.embed(question)
    t1 = time.time()
    flt = rag_store.search_filter(
        doc_id=info["file_id"] if scope == "file" else None, include_back_matter=True,
        user_ids=[user_id], case=info["case"] if scope in ("file", "case") else None)
    if settings.VECTOR_STORE == "s3vectors":
        import vector_s3
        hits = vector_s3.query(vector, k, doc_id=info["file_id"] if scope == "file" else None,
                               include_back_matter=True, user_ids=[user_id],
                               case=info["case"] if scope in ("file", "case") else None)
    else:
        knn = {"vector": vector, "k": k}
        if flt:
            knn["filter"] = flt
        resp = rag_store.client().search(index=settings.EVIDENCE_INDEX, body={
            "size": k, "_source": {"excludes": [rag_store.VECTOR_FIELD]},
            "query": {"knn": {rag_store.VECTOR_FIELD: knn}}})
        hits = [{"score": h["_score"], **h["_source"]} for h in resp["hits"]["hits"]]
    t2 = time.time()
    prompt = rag_answer.build_prompt(question, hits)
    answer, usage = rag_answer.call_llm(prompt, system=ask_api.EVIDENCE_PROMPT) if hits else ("No chunks found.", {})
    t3 = time.time()

    q = open_span(tracer, f"4. question: {question[:60]}", parent, t0)
    q.set_attribute("input.value", question)
    q.set_attribute("output.value", answer)
    add_span(tracer, "4.1 Titan V2: embed question", q, t0, t1, "EMBEDDING", {
        "embedding.model_name": settings.EMBED_MODEL_ID, "input.value": question,
        "embedding.dimensions": len(vector)})
    docs = {}
    for i, h in enumerate(hits):
        p = f"retrieval.documents.{i}.document"
        docs[f"{p}.id"] = str(h.get("chunk_id", ""))
        docs[f"{p}.content"] = h.get("text", "")
        docs[f"{p}.score"] = float(h.get("score") or 0)
        docs[f"{p}.metadata"] = json.dumps({"file_name": h.get("file_name"), "pages": h.get("pages")})
    store = "S3 Vectors" if settings.VECTOR_STORE == "s3vectors" else "OpenSearch"
    add_span(tracer, f"4.2 {store}: k-NN search, top {k}", q, t1, t2, "RETRIEVER",
             {"input.value": question, "retrieval.k": k, "retrieval.hits": len(hits), **docs})
    add_span(tracer, "4.3 Qwen3: write the answer", q, t2, t3, "LLM", {
        "llm.model_name": settings.LLM_MODEL_ID, "input.value": prompt, "output.value": answer,
        "llm.token_count.prompt": usage.get("inputTokens"),
        "llm.token_count.completion": usage.get("outputTokens"),
        "llm.token_count.total": usage.get("totalTokens")})
    q.end(end_time=ns(t3))
    return {"answer": answer, "hits": hits, "usage": usage,
            "rows": [("Titan V2: embed question", t1 - t0), (f"{store}: k-NN top {k}", t2 - t1),
                     ("Qwen3: write the answer", t3 - t2)], "total": t3 - t0}


# ---------- report ----------

def bar(sec, scale):
    return "█" * max(1, round(sec / scale * 30)) if sec > 0 else ""


def print_table(title, rows, total):
    scale = max([d for _, d in rows] + [0.001])
    print(f"\n{title}")
    for label, d in rows:
        print(f"  {label:<70} {d:7.2f} s  {bar(d, scale)}")
    print(f"  {'TOTAL':<70} {total:7.2f} s")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--user-id", required=True, help="64-hex user id (sha256 of the portal user id)")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--pdf", help="file to upload and trace")
    src.add_argument("--latest", action="store_true", help="trace your newest portal upload")
    src.add_argument("--key", help="trace this S3 upload key")
    ap.add_argument("--case", default="pipeline-demo", help="folder (case) to upload into with --pdf")
    ap.add_argument("--question", action="append", default=[], help="question to ask afterwards (repeatable)")
    ap.add_argument("--scope", choices=["file", "case", "all"], default="file",
                    help="search only this file (default), its folder, or all your documents")
    ap.add_argument("--k", type=int, default=settings.ASK_DEFAULT_K)
    ap.add_argument("--timeout", type=int, default=1200, help="seconds to wait for the worker")
    ap.add_argument("--keep", action="store_true",
                    help="with --pdf: do not tag the upload for purging (default: tagged harness-purge=true)")
    ap.add_argument("--phoenix", default="http://localhost:6006")
    ap.add_argument("--project", default="harness-pipeline")
    args = ap.parse_args()

    try:
        urllib.request.urlopen(args.phoenix, timeout=3)
    except Exception:
        print(f"! Phoenix is not answering at {args.phoenix}; start it with `phoenix serve` (continuing).")

    if args.pdf:
        print(f"Uploading {Path(args.pdf).name} to s3://{BUCKET} ...")
        key, up_start, up_end, size = upload(args.pdf, args.user_id, args.case, purge=not args.keep)
    else:
        if args.latest:
            obj = latest_upload(args.user_id)
        else:
            obj = s3.head_object(Bucket=BUCKET, Key=args.key)
            obj = {"Key": args.key, "LastModified": obj["LastModified"], "Size": obj["ContentLength"]}
        key, size = obj["Key"], obj["Size"]
        up_end = obj["LastModified"].timestamp()
        up_start = up_end          # portal upload: only its finish time is known
    info = paths.parse_upload_key(key)
    if info is None or info["user_id"] != args.user_id:
        sys.exit("That key is not one of this user's portal uploads.")
    print(f"File: {info['file_name']}  ({size / 1024:.0f} KB)\nWaiting for the evidence-worker ...")

    tags = wait_for_worker(key, up_end, args.timeout)
    timings = read_timings(info)
    if tags.get("pipeline-status") != "indexed":
        print(f"Worker finished with status {tags.get('pipeline-status')}: {tags.get('pipeline-reason', '')}")
    if timings is None:
        sys.exit("No timings.json for this file: it was processed before the worker recorded step times. "
                 "Upload it again (or use --pdf).")

    provider, tracer = setup_tracer(f"{args.phoenix}/v1/traces", args.project)
    root = open_span(tracer, f"document_pipeline: {info['file_name']}", None, up_start)
    root.set_attribute("input.value", info["file_name"])
    root.set_attribute("pipeline.file_bytes", size)
    root.set_attribute("pipeline.chunks", timings.get("chunks") or 0)

    outputs = step_outputs(info)
    w_start, w_end = timings["worker_start"], timings["worker_end"]
    rows = []
    if args.pdf:
        add_span(tracer, "1. upload to S3", root, up_start, up_end, attrs={"s3.key": key, "bytes": size})
        rows.append(("1. upload to S3", up_end - up_start))
    q_end = max(w_start, up_end)
    add_span(tracer, "2. SQS queue -> Lambda start", root, up_end, q_end,
             attrs={"lambda.cold_start": timings.get("cold_start")})
    rows.append(("2. SQS queue -> Lambda start" + (" (cold start)" if timings.get("cold_start") else ""),
                 q_end - up_end))

    worker = open_span(tracer, "3. evidence-worker (Lambda)", root, w_start)
    worker.set_attribute("lambda.memory_mb", str(timings.get("memory_mb") or ""))
    worker.set_attribute("lambda.cold_start", bool(timings.get("cold_start")))
    for i, st in enumerate(timings["steps"], 1):
        label, kind = STEP_LABELS.get(st["step"], (st["step"], "CHAIN"))
        facts = {k: v for k, v in st.items() if k not in ("step", "start", "end")}
        extra = ", ".join(f"{k} {v}" for k, v in facts.items() if k in ("store", "pdf_type", "route", "pages", "chunks", "ocr", "textract_pages",
                                                                  "parts", "parallel", "where", "cold", "reason",
                                                                  "error"))
        name = f"3.{i} {label}" + (f" ({extra})" if extra else "")
        attrs = {f"step.{k}": v for k, v in facts.items()}
        if st["step"] in outputs:
            attrs["output.value"], attrs["output.mime_type"] = outputs[st["step"]]
        add_span(tracer, name, worker, st["start"], st["end"], kind, attrs)
        rows.append((f"   3.{i} {label}" + (f" ({extra})" if extra else ""), st["end"] - st["start"]))
    worker.end(end_time=ns(w_end))
    rows.append(("3. evidence-worker total", w_end - w_start))
    ingest_total = w_end - up_start
    print_table("UPLOAD -> SEARCHABLE", rows, ingest_total)

    end = w_end
    for question in args.question:
        res = ask(tracer, root, question, args.user_id, info, args.k, args.scope)
        end = time.time()
        print_table(f"QUESTION: {question}", res["rows"], res["total"])
        print(f"\nAnswer:\n{res['answer']}\n")
        for n, h in enumerate(res["hits"], 1):
            print(f"  [{n}] {h.get('file_name')}  pages {h.get('pages')}  score {h.get('score'):.3f}")
        u = res["usage"]
        if u:
            print(f"  tokens: {u.get('inputTokens')} in / {u.get('outputTokens')} out")

    root.set_attribute("output.value", f"indexed {timings.get('chunks')} chunks in {ingest_total:.1f}s")
    root.end(end_time=ns(max(end, w_end)))
    provider.force_flush()
    print(f"\nPhoenix: {args.phoenix}  ->  project '{args.project}'  ->  newest trace")


if __name__ == "__main__":
    main()
