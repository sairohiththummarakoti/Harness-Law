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


def convert_hybrid(local_path, scanned_docs):
    """Hybrid PDF: Docling (OCR off) for the runs of text pages, Textract pages in between, in page order."""
    import textract_pages
    import windows
    from docling_core.types.doc import DoclingDocument

    conv = converter(False)
    by_page = {min(d.pages): d for d in scanned_docs}       # one Textract document per scanned page
    parts = []
    for kind, first, last in textract_pages.runs(windows.page_count(local_path), list(by_page)):
        if kind == "scanned":
            parts += [by_page[p] for p in range(first, last + 1)]
        else:
            parts += windows.convert_pages_in_windows(
                lambda p, r: conv.convert(p, page_range=r).document, local_path, first, last, settings.PAGE_WINDOW)
    return parts[0] if len(parts) == 1 else DoclingDocument.concatenate(parts)


def convert_with_textract(local_path, scanned_pages, name, timer):
    """Textract for the scanned pages + Docling (OCR off) for the text pages. None if Textract fails."""
    import textract_pages
    try:
        with timer.step("textract", pages=len(scanned_pages), dpi=settings.TEXTRACT_DPI):
            scanned_docs = textract_pages.scanned_pages_documents(local_path, scanned_pages, name)
    except Exception as e:                                   # access, throttling, unsupported page...
        log.warning("Textract failed for %s, using Docling OCR for the whole PDF: %s", name, e)
        timer.steps[-1]["error"] = str(e)[:300]
        return None
    if False not in _converters:
        with timer.step("docling_load", ocr=False):
            converter(False)
    with timer.step("docling_convert", ocr=False, textract_pages=len(scanned_pages)) as rec:
        doc = convert_hybrid(local_path, scanned_docs)
        rec["pages"] = len(getattr(doc, "pages", None) or {})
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
    info = paths.parse_upload_key(key)
    if info is None:
        return "skipped"                      # derived files, healthchecks, other prefixes
    cold, _cold = _cold, False                # first real upload in this container
    if not paths.is_supported(info):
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
        if pdf_class and pdf_class["pdf_type"] == "hybrid" and settings.HYBRID_ROUTE == "textract":
            doc = convert_with_textract(local, pdf_class["scanned_page_numbers"], info["file_name"], timer)
        if doc is None:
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


def handler(event, context):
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
