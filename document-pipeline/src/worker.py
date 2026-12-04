"""evidence-worker Lambda: portal uploads -> Docling -> chunks -> RAG index.

Trigger: SQS queue harnesslaw-prod-evidence-jobs (S3 ObjectCreated events for users/).
For each portal upload (users/<user>/<case>/files/<folder>/upload-<hash>-<name>):
  1. skip anything else (derived files, healthchecks, unsupported types)
  2. Docling converts the file (PDF in page windows; DOCX, PPTX, XLSX, images, email ... natively)
  3. write derived/upload-<hash>/document.txt and docling.json next to the upload
  4. HybridChunker + overlap -> derived/upload-<hash>/chunks.jsonl
  5. Titan embeddings -> OpenSearch index EVIDENCE_INDEX, every chunk tagged with
     user_id, case, file_id, file_name (searches are always filtered by user)
  6. tag the upload: pipeline-status = indexed | unsupported | failed, chunks = N
Failed messages are reported back to SQS (partial batch response); after 5 tries the
queue moves them to its dead-letter queue.
"""
import json
import logging
import os
import traceback
import urllib.parse

import boto3

import chunker
import evidence_paths as paths
import indexer
import settings

log = logging.getLogger()
log.setLevel(logging.INFO)
s3 = boto3.client("s3")

_converter = None


def converter():
    """Docling converter for all supported formats, using the models baked into the image."""
    global _converter
    if _converter is None:
        import pdf_to_text
        from docling.datamodel.base_models import InputFormat
        from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption

        opts = pdf_to_text.build_pipeline_options()
        _converter = DocumentConverter(format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=opts),
            InputFormat.IMAGE: ImageFormatOption(pipeline_options=opts),
        })
    return _converter


def convert(local_path, extension):
    """DoclingDocument for any supported file. PDFs go page-window by page-window."""
    import recovery
    import windows

    conv = converter()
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


def tag_upload(bucket, key, status, chunks=None, reason=None):
    tags = [{"Key": "pipeline-status", "Value": status}]
    if chunks is not None:
        tags.append({"Key": "chunks", "Value": str(chunks)})
    if reason:
        tags.append({"Key": "pipeline-reason", "Value": "".join(c for c in reason if c.isalnum() or c in " -_.:/")[:250]})
    s3.put_object_tagging(Bucket=bucket, Key=key, Tagging={"TagSet": tags})


def put(bucket, key, body, content_type):
    s3.put_object(Bucket=bucket, Key=key, Body=body, ContentType=content_type)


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


def process(bucket, key, size=None):
    """Returns a short status string. Raises on errors that are worth retrying."""
    info = paths.parse_upload_key(key)
    if info is None:
        return "skipped"                      # derived files, healthchecks, other prefixes
    if not paths.is_supported(info):
        tag_upload(bucket, key, "unsupported", reason=f"file type .{info['extension']}")
        return "unsupported"
    if size and size > settings.MAX_FILE_MB * 1024 * 1024:
        tag_upload(bucket, key, "unsupported", reason=f"larger than {settings.MAX_FILE_MB:g} MB")
        return "too-large"

    local = os.path.join("/tmp", f"{info['file_id']}.{info['extension']}")
    try:
        tag_upload(bucket, key, "processing")
        s3.download_file(bucket, key, local)
        doc = convert(local, info["extension"])

        put(bucket, paths.derived_key(info, "document.txt"),
            doc.export_to_markdown().encode("utf-8"), "text/plain; charset=utf-8")
        put(bucket, paths.derived_key(info, "docling.json"),
            json.dumps(doc.export_to_dict(), ensure_ascii=False).encode("utf-8"), "application/json")

        chunks = chunk_records(chunker.chunk_document(doc), info, bucket, key)
        put(bucket, paths.derived_key(info, "chunks.jsonl"),
            ("\n".join(json.dumps(c, ensure_ascii=False) for c in chunks) + "\n").encode("utf-8"),
            "application/x-ndjson")

        indexed, removed = indexer.index_chunks(chunks, index=settings.EVIDENCE_INDEX)
        tag_upload(bucket, key, "indexed", chunks=indexed)
        log.info("Indexed %s for user %s case %s: %d chunks (%d stale removed)",
                 info["file_name"], info["user_id"][:12], info["case"], indexed, removed)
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
            results.append({"key": key, "status": process(bucket, key, rec["s3"]["object"].get("size"))})
        except Exception:
            failures.append({"itemIdentifier": message_id})
    log.info("Batch results: %s", results)
    return {"batchItemFailures": failures}
