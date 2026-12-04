"""Lambda 2: Docling document -> chunks, using Docling's HybridChunker.

Trigger: S3 ObjectCreated on <JSON_PREFIX>*.json
Writes:  <CHUNKS_PREFIX>.../name.jsonl  (one chunk per line)

HybridChunker splits along the document's own structure (sections, paragraphs,
tables, list items), splits anything over the token limit, and merges small
neighbours that share the same headings. Docling has no overlap setting, so we
add one step: each chunk is prefixed with the last ~OVERLAP_TOKENS tokens of
the previous chunk. HybridChunker gets MAX_TOKENS - OVERLAP_TOKENS so that the
final chunk (overlap + content) stays within MAX_TOKENS.
"""
import json
import logging
import re
import urllib.parse

from docling_core.transforms.chunker.hybrid_chunker import HybridChunker
from docling_core.types.doc import DocItemLabel, DoclingDocument

import settings

log = logging.getLogger()
log.setLevel(logging.INFO)

SAFETY = 5  # tokens reserved for the joiner between overlap and content
_tokenizer = None


def get_tokenizer():
    """Docling's OpenAI tokenizer wrapper around tiktoken (cl100k_base by default)."""
    global _tokenizer
    if _tokenizer is None:
        import tiktoken
        from docling_core.transforms.chunker.tokenizer.openai import OpenAITokenizer
        _tokenizer = OpenAITokenizer(
            tokenizer=tiktoken.get_encoding(settings.TOKEN_ENCODING),
            max_tokens=settings.MAX_TOKENS - settings.OVERLAP_TOKENS - SAFETY,
        )
    return _tokenizer


def _tail(text, tokenizer, n):
    """Last ~n tokens of text, starting at a word boundary."""
    enc = tokenizer.get_tokenizer()
    ids = enc.encode(text, disallowed_special=())
    if len(ids) <= n:
        return text
    tail = enc.decode(ids[-n:])
    cut = re.search(r"\s", tail)
    return tail[cut.end():] if cut else tail


def _pages(chunk):
    pages = set()
    for item in chunk.meta.doc_items:
        for prov in getattr(item, "prov", None) or []:
            pages.add(prov.page_no)
    return sorted(pages)


def chunk_document(doc: DoclingDocument, tokenizer=None):
    """Returns a list of dicts: text, headings, pages, labels, token_count."""
    tokenizer = tokenizer or get_tokenizer()
    chunker = HybridChunker(tokenizer=tokenizer, merge_peers=True, repeat_table_header=True)

    out, previous = [], None
    for chunk in chunker.chunk(dl_doc=doc):
        body = chunker.contextualize(chunk=chunk)  # chunk text with its section headings
        overlap = _tail(previous, tokenizer, settings.OVERLAP_TOKENS) if previous else ""
        text = f"{overlap}\n\n{body}" if overlap else body
        labels = sorted({str(getattr(i, "label", "")) for i in chunk.meta.doc_items})
        out.append({
            "text": text,
            "headings": chunk.meta.headings or [],
            "pages": _pages(chunk),
            "labels": labels,
            "has_table": any(getattr(i, "label", None) == DocItemLabel.TABLE for i in chunk.meta.doc_items),
            "overlap_tokens": tokenizer.count_tokens(overlap) if overlap else 0,
            "token_count": tokenizer.count_tokens(text),
        })
        previous = body
    return out


def handler(event, context):
    import boto3
    s3 = boto3.client("s3")
    results = []
    for rec in event.get("Records", []):
        bucket = rec["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(rec["s3"]["object"]["key"])
        if not key.endswith(".json") or not key.startswith(settings.JSON_PREFIX):
            log.info("Skipping %s", key)
            continue

        rel = settings.relative_key(key, settings.JSON_PREFIX)
        raw = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
        doc = DoclingDocument.model_validate_json(raw)
        chunks = chunk_document(doc)

        doc_id = rel.replace("/", "__")
        lines = [json.dumps({
            "chunk_id": f"{doc_id}::{i:04d}",
            "doc_id": doc_id,
            "chunk_index": i,
            "total_chunks": len(chunks),
            "source_pdf": f"s3://{bucket}/{settings.PDF_PREFIX}{rel}.pdf",
            "source_json": f"s3://{bucket}/{key}",
            **c,
        }, ensure_ascii=False) for i, c in enumerate(chunks)]

        out_key = f"{settings.CHUNKS_PREFIX}{rel}.jsonl"
        s3.put_object(Bucket=bucket, Key=out_key, Body=("\n".join(lines) + "\n").encode("utf-8"),
                      ContentType="application/x-ndjson")
        sizes = [c["token_count"] for c in chunks]
        log.info("Chunked %s -> %s: %d chunks, max %d tokens", key, out_key, len(chunks), max(sizes, default=0))
        results.append({"input": key, "output": out_key, "chunks": len(chunks), "max_tokens": max(sizes, default=0)})
    return {"status": "ok", "chunked": results}
