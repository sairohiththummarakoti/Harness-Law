"""evidence-worker Lambda: portal uploads -> Docling -> chunks -> RAG index.

Trigger: SQS queue harnesslaw-prod-evidence-jobs (S3 ObjectCreated events for users/).
For each portal upload (users/<user>/<case>/files/<folder>/upload-<hash>-<name>):
  1. skip anything else (derived files, healthchecks, unsupported types)
  2. Docling converts the file (PDF in page windows; DOCX, PPTX, XLSX, images, email ... natively)
  3. write derived/upload-<hash>/document.txt and docling.json next to the upload
  4. HybridChunker + overlap -> derived/upload-<hash>/chunks.jsonl
  5. Titan embeddings -> OpenSearch index EVIDENCE_INDEX, every chunk tagged with
     user_id, case, file_id, file_name (searches are always filtered by user)
  6. write derived/upload-<hash>/timings.json: start and end of every step above
     (read by eval/trace_pipeline.py to draw the whole run in Phoenix)
  7. tag the upload: pipeline-status = indexed | unsupported | failed, chunks = N
Failed messages are reported back to SQS (partial batch response); after 5 tries the
queue moves them to its dead-letter queue.
"""
import json
import logging
import os
import time
import traceback
import urllib.parse
from contextlib import contextmanager

import boto3

import chunker
import evidence_paths as paths
import harness_job
import indexer
import settings

log = logging.getLogger()
log.setLevel(logging.INFO)
s3 = boto3.client("s3")

_converters = {}   # one Docling converter per OCR setting, loaded once per container
_cold = True  # first invocation of this Lambda container


class StepTimer:
    """Start and end (epoch seconds) of each processing step, plus a few facts about it."""

    def __init__(self):
        self.steps = []

    @contextmanager
    def step(self, name, **facts):
        rec = {"step": name, "start": time.time(), **facts}
        self.steps.append(rec)
        try:
            yield rec
        finally:
            rec["end"] = time.time()

    def summary(self):
        return ", ".join(f"{s['step']} {s['end'] - s['start']:.2f}s" for s in self.steps if "end" in s)


def converter(ocr=None):
    """Docling converter (OCR on or off for PDFs; images always OCR), models baked into the image."""
    ocr = settings.DOCLING_OCR if ocr is None else ocr
    if ocr not in _converters:
        import pdf_to_text
        from docling.datamodel.base_models import InputFormat
        from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption

        _converters[ocr] = DocumentConverter(format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=pdf_to_text.build_pipeline_options(do_ocr=ocr)),
            InputFormat.IMAGE: ImageFormatOption(pipeline_options=pdf_to_text.build_pipeline_options(do_ocr=True)),
        })
    return _converters[ocr]


_lambda = None


def lambda_client():
    global _lambda
    if _lambda is None:
        from botocore.config import Config
        _lambda = boto3.client("lambda", config=Config(read_timeout=900, connect_timeout=10,
                                                       retries={"max_attempts": 0}))
    return _lambda


def convert_ranges(local, ranges, ocr):
    """{first_page: DoclingDocument} for each page range, converted in this Lambda."""
    conv = converter(ocr)
    return {a: conv.convert(local, page_range=(a, b)).document for a, b in ranges}


def convert_remote(bucket, key, ranges, ocr):
    """Page ranges converted by a copy of this worker. Returns ({first_page: DoclingDocument}, facts)."""
    from docling_core.types.doc import DoclingDocument

    resp = lambda_client().invoke(
        FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"], InvocationType="RequestResponse",
        Payload=json.dumps({"convert_pages": {"bucket": bucket, "key": key, "ranges": [list(r) for r in ranges],
                                              "ocr": ocr}}).encode())
    body = json.loads(resp["Payload"].read() or b"{}")
    if resp.get("FunctionError") or "error" in body:
        raise RuntimeError(body.get("error") or body.get("errorMessage") or "remote conversion failed")
    if "part_key" in body:                                    # large part: passed through S3
        raw = s3.get_object(Bucket=bucket, Key=body["part_key"])["Body"].read()
        try:
            s3.delete_object(Bucket=bucket, Key=body["part_key"])
        except Exception:
            pass
        docs = json.loads(raw)
    else:
        docs = body["docs"]
    facts = {k: body[k] for k in ("seconds", "load_seconds", "cold") if k in body}
    return {int(first): DoclingDocument.model_validate(d) for first, d in docs.items()}, facts


def handle_convert_pages(req):
    """Runs in a copy of the worker: convert page ranges and return them (inline, or via S3 if large)."""
    global _cold
    started, cold = time.time(), _cold
    _cold = False
    info = paths.parse_upload_key(req["key"])
    if not paths.is_supported(info):          # page ranges are only sent for PDFs (name may be cut)
        info["extension"] = "pdf"
    local = os.path.join("/tmp", f"{info['file_id']}.{info['extension']}")
    try:
        if not os.path.exists(local):
            s3.download_file(req["bucket"], req["key"], local)
        load_seconds = 0.0
        if req["ocr"] not in _converters:
            t = time.time()
            converter(req["ocr"])
            load_seconds = time.time() - t
        docs = convert_ranges(local, [tuple(r) for r in req["ranges"]], req["ocr"])
        body = json.dumps({str(a): d.export_to_dict() for a, d in docs.items()}, ensure_ascii=False)
        out = {"seconds": round(time.time() - started, 2), "load_seconds": round(load_seconds, 2), "cold": cold}
        if len(body) < 5_000_000:                             # synchronous Lambda responses are limited to 6 MB
            out["docs"] = json.loads(body)
        else:
            first = req["ranges"][0][0]
            out["part_key"] = paths.derived_key(info, f"parts/{first:04d}-{time.time_ns()}.json")
            put(req["bucket"], out["part_key"], body.encode("utf-8"), "application/json")
        return out
    except Exception as e:
        log.exception("convert_pages failed for %s ranges %s", req.get("key"), req.get("ranges"))
        return {"error": f"{type(e).__name__}: {e}"[:500]}


SAMPLE_PDF = "/opt/tests/data/citation_table.pdf"   # baked into the image (tests/), one page with a table
_primed = set()


def prime(ocr):
    """Load the Docling models for real: Docling loads them on the first conversion, not when the converter
    is created, so the warm-up converts a one-page sample (takes the 20-35 s first-conversion cost off uploads)."""
    conv = converter(ocr)
    if ocr in _primed:
        return
    try:
        from docling.datamodel.base_models import InputFormat
        if hasattr(conv, "initialize_pipeline"):
            conv.initialize_pipeline(InputFormat.PDF)
        if os.path.exists(SAMPLE_PDF):
            conv.convert(SAMPLE_PDF, page_range=(1, 1))
        _primed.add(ocr)
    except Exception as e:
        log.warning("Docling warm-up conversion failed (ocr=%s): %s", ocr, e)


def handle_warm(event):
    """Keep-warm ping: load the Docling models (with a sample conversion) in this container and, for warm=N,
    in N-1 more containers at the same time."""
    global _cold
    n, started = int(event.get("warm") or 1), time.time()
    futures = []
    if n > 1 and not event.get("child"):
        from concurrent.futures import ThreadPoolExecutor
        pool = ThreadPoolExecutor(max_workers=n - 1)
        payload = json.dumps({"warm": 1, "child": True, "hold": event.get("hold", 2)}).encode()
        futures = [pool.submit(lambda_client().invoke, FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"],
                               InvocationType="RequestResponse", Payload=payload) for _ in range(n - 1)]
    prime(False)
    if settings.WARM_OCR:
        prime(True)
    _cold = False
    if event.get("child"):
        time.sleep(float(event.get("hold", 2)))               # overlap with the others -> separate containers
    for f in futures:
        try:
            f.result()
        except Exception as e:
            log.warning("warm-up copy failed: %s", e)
    return {"warm": n, "seconds": round(time.time() - started, 2)}


def convert_pdf(bucket, key, local, info, pdf_class, timer):
    """Native / scanned / hybrid PDF, page ranges in parallel (parallel_convert.py)."""
    import parallel_convert
    import recovery
    import textract_pages
    import windows

    pdf_type = pdf_class["pdf_type"]
    the_plan = parallel_convert.plan(windows.page_count(local), pdf_type, pdf_class["scanned_page_numbers"],
                                     textract=settings.HYBRID_ROUTE == "textract")
    for ocr in sorted({g["ocr"] for g in the_plan["groups"]}):
        if ocr not in _converters:
            with timer.step("docling_load", ocr=ocr):
                converter(ocr)
    parts, stats = parallel_convert.run(
        the_plan,
        convert_local=lambda ranges, o: convert_ranges(local, ranges, o),
        convert_remote=lambda ranges, o: convert_remote(bucket, key, ranges, o),
        read_textract=lambda pages: textract_pages.scanned_pages_documents(local, pages, info["file_name"]),
        timer=timer, fanout=settings.FANOUT and bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME")))
    if stats["remote_hedged"] or stats["remote_failed"] or stats["textract_failed"]:
        log.warning("Parallel conversion fallbacks for %s: %s", info["file_name"], stats)
    doc = parallel_convert.join(parts)
    if pdf_type == "native" and recovery.needs_recovery(doc, local, settings.RECOVERY_RATIO):
        recovery.append_recovered_content(doc, local)
    return doc


def convert(local_path, extension, ocr=None):
    """DoclingDocument for any supported file. PDFs go page-window by page-window."""
    import recovery
    import windows

    conv = converter(ocr)
    if extension == "pdf":
        doc = windows.convert_in_windows(
            lambda p, r: conv.convert(p, page_range=r).document, local_path, settings.PAGE_WINDOW)
        if recovery.needs_recovery(doc, local_path, settings.RECOVERY_RATIO):
            recovery.append_recovered_content(doc, local_path)
        return doc
    return conv.convert(local_path).document


def s3_records(event):
    """S3 records from an SQS event (each SQS body is an S3 event notification)."""
    for msg in event.get("Records", []):
        body = json.loads(msg.get("body") or "{}")
        if body.get("Event") == "s3:TestEvent":
            continue
        for rec in body.get("Records", []):
            yield msg["messageId"], rec


PIPELINE_TAGS = ("pipeline-status", "chunks", "pipeline-reason")
PURGE_TAG = "harness-purge"   # test uploads: an S3 lifecycle rule deletes objects with harness-purge=true


def current_tags(bucket, key):
    try:
        return {t["Key"]: t["Value"] for t in s3.get_object_tagging(Bucket=bucket, Key=key)["TagSet"]}
    except Exception:
        return {}


def tag_upload(bucket, key, status, chunks=None, reason=None):
    """Sets the pipeline tags and keeps any other tags on the upload (e.g. harness-purge)."""
    tags = [{"Key": k, "Value": v} for k, v in current_tags(bucket, key).items() if k not in PIPELINE_TAGS]
    tags.append({"Key": "pipeline-status", "Value": status})
    if chunks is not None:
        tags.append({"Key": "chunks", "Value": str(chunks)})
    if reason:
        tags.append({"Key": "pipeline-reason", "Value": "".join(c for c in reason if c.isalnum() or c in " -_.:/")[:250]})
    s3.put_object_tagging(Bucket=bucket, Key=key, Tagging={"TagSet": tags})


def put(bucket, key, body, content_type, tagging=None):
    extra = {"Tagging": tagging} if tagging else {}
    s3.put_object(Bucket=bucket, Key=key, Body=body, ContentType=content_type, **extra)


def chunk_records(chunks, info, bucket, key):
    """Chunk dicts with the per-user metadata the RAG index and the portal need."""
    out = []
    for i, c in enumerate(chunks):
        out.append({
            "chunk_id": f"{info['file_id']}::{i:04d}",
            "doc_id": info["file_id"],
            "user_id": info["user_id"],
            "case": info["case"],
            "file_id": info["file_id"],
            "folder_id": info["folder_id"],
            "file_name": info["file_name"],
            "chunk_index": i,
            "total_chunks": len(chunks),
            "source_key": key,
            "source_pdf": f"s3://{bucket}/{key}",
            "source_json": f"s3://{bucket}/{paths.derived_key(info, 'docling.json')}",
            **c,
        })
    return out


def process(bucket, key, size=None, event_time=None):
    """Returns a short status string. Raises on errors that are worth retrying."""
    global _cold
    started = time.time()
    if harness_job.is_request(key):           # portal: "Create Harness document" for one folder
        return harness_job.run(bucket, key, remaining_ms=_remaining_ms)
    info = paths.parse_upload_key(key)
    if info is None:
        return "skipped"                      # derived files, healthchecks, other prefixes
    cold, _cold = _cold, False                # first real upload in this container
    if not paths.is_supported(info):
        # Name cut short (no ".pdf")? Look at the first bytes before giving up.
        head = s3.get_object(Bucket=bucket, Key=key, Range="bytes=0-7")["Body"].read()
        sniffed = paths.sniff_extension(head)
        if sniffed:
            log.info("No usable extension on %s (.%s); content is %s", key, info["extension"], sniffed)
            info["extension"] = sniffed
        else:
            tag_upload(bucket, key, "unsupported", reason=f"file type .{info['extension']}")
            return "unsupported"
    if size and size > settings.MAX_FILE_MB * 1024 * 1024:
        tag_upload(bucket, key, "unsupported", reason=f"larger than {settings.MAX_FILE_MB:g} MB")
        return "too-large"

    local = os.path.join("/tmp", f"{info['file_id']}.{info['extension']}")
    timer = StepTimer()
    try:
        tag_upload(bucket, key, "processing")
        with timer.step("download", bytes=size):
            s3.download_file(bucket, key, local)
        # derived files of a test upload are purged together with it
        derived_tags = f"{PURGE_TAG}=true" if current_tags(bucket, key).get(PURGE_TAG) == "true" else None
        ocr, pdf_class, doc = settings.DOCLING_OCR, None, None
        if info["extension"] == "pdf" and settings.OCR_ROUTING:
            with timer.step("classify") as rec:
                import classify
                pdf_class = classify.classify_pdf(local)
                ocr = classify.ocr_for(pdf_class["pdf_type"])
                rec.update(pdf_class, route=classify.route_for(pdf_class["pdf_type"]))
                rec["scanned_page_numbers"] = pdf_class["scanned_page_numbers"][:50]
        if pdf_class:
            doc = convert_pdf(bucket, key, local, info, pdf_class, timer)
        else:
            if ocr not in _converters:
                with timer.step("docling_load", ocr=ocr):
                    converter(ocr)
            with timer.step("docling_convert", ocr=ocr) as rec:
                doc = convert(local, info["extension"], ocr)
                rec["pages"] = len(getattr(doc, "pages", None) or {})

        with timer.step("write_txt") as rec:
            text = doc.export_to_markdown().encode("utf-8")
            put(bucket, paths.derived_key(info, "document.txt"), text, "text/plain; charset=utf-8", derived_tags)
            rec["bytes"] = len(text)
        with timer.step("write_json") as rec:
            body = json.dumps(doc.export_to_dict(), ensure_ascii=False).encode("utf-8")
            put(bucket, paths.derived_key(info, "docling.json"), body, "application/json", derived_tags)
            rec["bytes"] = len(body)

        with timer.step("chunk") as rec:
            chunks = chunk_records(chunker.chunk_document(doc), info, bucket, key)
            rec["chunks"] = len(chunks)
            rec["max_tokens"] = max((c.get("token_count") or 0 for c in chunks), default=0)
        with timer.step("write_jsonl") as rec:
            body = ("\n".join(json.dumps(c, ensure_ascii=False) for c in chunks) + "\n").encode("utf-8")
            put(bucket, paths.derived_key(info, "chunks.jsonl"), body, "application/x-ndjson", derived_tags)
            rec["bytes"] = len(body)

        # index_chunks adds its own "embed" (Titan) and "index" (OpenSearch bulk) steps
        indexed, removed = indexer.index_chunks(chunks, index=settings.EVIDENCE_INDEX, timer=timer)

        put(bucket, paths.derived_key(info, "timings.json"), json.dumps({
            "source_key": key, "file_name": info["file_name"], "event_time": event_time,
            "worker_start": started, "worker_end": time.time(), "cold_start": cold,
            "memory_mb": os.environ.get("AWS_LAMBDA_FUNCTION_MEMORY_SIZE"),
            "chunks": indexed, "steps": timer.steps,
        }).encode("utf-8"), "application/json", derived_tags)
        tag_upload(bucket, key, "indexed", chunks=indexed)
        log.info("Indexed %s for user %s case %s: %d chunks (%d stale removed) in %.1fs: %s",
                 info["file_name"], info["user_id"][:12], info["case"], indexed, removed,
                 time.time() - started, timer.summary())
        return "indexed"
    except Exception as e:
        log.exception("Failed %s", key)
        try:
            tag_upload(bucket, key, "failed", reason=f"{type(e).__name__}: {e}")
            put(bucket, paths.derived_key(info, "error.json"),
                json.dumps({"source_key": key, "error": traceback.format_exc(limit=5)}).encode(),
                "application/json")
        except Exception:
            log.exception("Could not record failure for %s", key)
        raise
    finally:
        if os.path.exists(local):
            os.remove(local)


_context = None


def _remaining_ms():
    return _context.get_remaining_time_in_millis() if _context else 900_000


def handler(event, context):
    global _context
    _context = context
    if "convert_pages" in event:          # a copy of the worker converting one page range
        return handle_convert_pages(event["convert_pages"])
    if "warm_harness" in event:           # scheduled ping: keep the Harness model loaded in Bedrock
        return harness_job.keep_warm()
    if "warm" in event:                   # scheduled keep-warm ping
        return handle_warm(event)
    failures, results = [], []
    for message_id, rec in s3_records(event):
        bucket = rec["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(rec["s3"]["object"]["key"])
        try:
            results.append({"key": key, "status": process(bucket, key, rec["s3"]["object"].get("size"),
                                                          rec.get("eventTime"))})
        except Exception:
            failures.append({"itemIdentifier": message_id})
    log.info("Batch results: %s", results)
    return {"batchItemFailures": failures}
