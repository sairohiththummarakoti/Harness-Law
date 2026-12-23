"""Lambda 1: PDF -> Docling document.

Trigger: S3 ObjectCreated on <PDF_PREFIX>*.pdf
Writes:  <TXT_PREFIX>.../name.txt    readable markdown
         <JSON_PREFIX>.../name.json  Docling document (triggers the chunker)
"""
import json
import logging
import os
import traceback
import urllib.parse

import boto3
from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.document_converter import DocumentConverter, PdfFormatOption

import recovery
import settings
import windows

log = logging.getLogger()
log.setLevel(logging.INFO)
s3 = boto3.client("s3")


def build_pipeline_options(do_ocr=None):
    opts = PdfPipelineOptions(artifacts_path=settings.DOCLING_ARTIFACTS)
    opts.do_ocr = settings.DOCLING_OCR if do_ocr is None else do_ocr   # scanned pages
    opts.do_table_structure = True  # tables as rows and columns
    if settings.LOW_MEMORY:
        # Fewer pages in flight at once: slower, but a smaller memory peak.
        # queue_max_size limits how many rendered pages wait between pipeline
        # stages (Docling's default is 100, which lets a fast stage run far ahead).
        for name, value in (("layout_batch_size", 1), ("ocr_batch_size", 1),
                            ("table_batch_size", 1), ("queue_max_size", 2)):
            if hasattr(opts, name):
                setattr(opts, name, value)
        try:
            from docling.datamodel.settings import settings as docling_settings
            docling_settings.perf.page_batch_size = 1
        except Exception:  # older Docling versions
            log.info("page_batch_size not available")
    return opts


def build_converter():
    opts = build_pipeline_options()
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})


converter = build_converter()  # loaded once per container


def _convert_range(pdf_path, page_range):
    return converter.convert(pdf_path, page_range=page_range).document


def convert(pdf_path):
    """Returns (DoclingDocument, recovered: bool)."""
    doc = windows.convert_in_windows(_convert_range, pdf_path, settings.PAGE_WINDOW)
    if recovery.needs_recovery(doc, pdf_path, settings.RECOVERY_RATIO):
        recovery.append_recovered_content(doc, pdf_path)
        return doc, True
    return doc, False


def record_failure(bucket, key, error):
    rel = settings.relative_key(key, settings.PDF_PREFIX)
    s3.put_object(
        Bucket=bucket, Key=f"{settings.FAILED_PREFIX}{rel}.json",
        Body=json.dumps({"stage": "pdf_to_text", "source": key, "error": error}).encode(),
        ContentType="application/json",
    )


def handler(event, context):
    results = []
    for rec in event.get("Records", []):
        bucket = rec["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(rec["s3"]["object"]["key"])
        if not key.lower().endswith(".pdf") or not key.startswith(settings.PDF_PREFIX):
            log.info("Skipping %s", key)
            continue

        rel = settings.relative_key(key, settings.PDF_PREFIX)
        local_pdf = os.path.join("/tmp", os.path.basename(key))
        try:
            s3.download_file(bucket, key, local_pdf)
            doc, recovered = convert(local_pdf)

            txt_key = f"{settings.TXT_PREFIX}{rel}.txt"
            json_key = f"{settings.JSON_PREFIX}{rel}.json"
            s3.put_object(Bucket=bucket, Key=txt_key,
                          Body=doc.export_to_markdown().encode("utf-8"),
                          ContentType="text/plain; charset=utf-8")
            # JSON last: it triggers chunking, so the .txt is already in place
            s3.put_object(Bucket=bucket, Key=json_key,
                          Body=json.dumps(doc.export_to_dict(), ensure_ascii=False).encode("utf-8"),
                          ContentType="application/json")
            log.info("Converted %s -> %s, %s (recovered=%s)", key, txt_key, json_key, recovered)
            results.append({"input": key, "txt": txt_key, "json": json_key, "recovered": recovered})
        except Exception:
            log.exception("Failed to convert %s", key)
            record_failure(bucket, key, traceback.format_exc(limit=5))
            raise
        finally:
            if os.path.exists(local_pdf):
                os.remove(local_pdf)
    return {"status": "ok", "converted": results}
