"""Lambda 3: chunks -> OpenSearch vector index (RAG).

Trigger: S3 ObjectCreated on <CHUNKS_PREFIX>*.jsonl
For each chunk: embed the text with Titan Text Embeddings V2 (Bedrock) and
index it with its metadata, using chunk_id as the document ID. Chunks of the
same document that are no longer present (e.g. after re-processing) are deleted.
"""
import json
import logging
import urllib.parse
from contextlib import nullcontext

import boto3
from opensearchpy import helpers

import rag_store
import settings

log = logging.getLogger()
log.setLevel(logging.INFO)

METADATA_FIELDS = ("chunk_id", "doc_id", "chunk_index", "total_chunks", "text", "headings",
                   "pages", "labels", "has_table", "token_count", "source_pdf", "source_json",
                   "user_id", "case", "file_id", "folder_id", "file_name", "source_key")


def read_chunks(raw_jsonl):
    return [json.loads(line) for line in raw_jsonl.splitlines() if line.strip()]


def build_actions(chunks, vectors, stale_ids, index):
    """Bulk actions: index every chunk (ID = chunk_id) and delete stale chunk IDs."""
    actions = []
    for chunk, vector in zip(chunks, vectors):
        doc = {f: chunk.get(f) for f in METADATA_FIELDS}
        doc[rag_store.VECTOR_FIELD] = vector
        actions.append({"_op_type": "index", "_index": index, "_id": chunk["chunk_id"], "_source": doc})
    for stale in sorted(stale_ids):
        actions.append({"_op_type": "delete", "_index": index, "_id": stale})
    return actions


def index_chunks(chunks, os_client=None, index=None, timer=None):
    """Embeds and indexes one document's chunks. Returns (indexed, deleted).

    timer: optional worker.StepTimer; records the "embed" and "index" steps.
    """
    def step(name, **facts):
        return timer.step(name, **facts) if timer else nullcontext({})

    chunks = [c for c in chunks if (c.get("text") or "").strip()]
    if not chunks:
        return 0, 0
    if settings.VECTOR_STORE == "s3vectors":
        return _index_s3vectors(chunks, step)

    index = index or settings.OPENSEARCH_INDEX
    os_client = os_client or rag_store.client()
    rag_store.ensure_index(os_client, index)

    doc_id = chunks[0]["doc_id"]
    new_ids = {c["chunk_id"] for c in chunks}
    stale = rag_store.existing_chunk_ids(doc_id, os_client, index) - new_ids

    with step("embed", chunks=len(chunks), model=settings.EMBED_MODEL_ID):
        vectors = rag_store.embed_many([c["text"] for c in chunks])
    with step("index", chunks=len(chunks), stale=len(stale), index=index, store="opensearch"):
        actions = build_actions(chunks, vectors, stale, index)
        ok, errors = helpers.bulk(os_client, actions, raise_on_error=False)
    if errors:
        raise RuntimeError(f"{len(errors)} bulk errors for {doc_id}: {errors[:3]}")
    return len(chunks), len(stale)


def _index_s3vectors(chunks, step):
    """S3 Vectors: write the chunks (key = chunk_id) and delete keys a re-processed document no longer has."""
    import vector_s3

    doc_id = chunks[0]["doc_id"]
    with step("embed", chunks=len(chunks), model=settings.EMBED_MODEL_ID):
        vectors = rag_store.embed_many([c["text"] for c in chunks])
    with step("index", chunks=len(chunks), index=settings.S3V_INDEX, store="s3vectors"):
        vector_s3.put_chunks(chunks, vectors)
        # chunk IDs are <doc_id>::0000.. : remove any higher numbers left from an earlier, longer version
        stale = [f"{doc_id}::{i:04d}" for i in range(len(chunks), len(chunks) + 500)]
        vector_s3.delete_keys(stale)
    return len(chunks), 0


def handler(event, context):
    s3 = boto3.client("s3")
    results = []
    for rec in event.get("Records", []):
        bucket = rec["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(rec["s3"]["object"]["key"])
        if not key.endswith(".jsonl") or not key.startswith(settings.CHUNKS_PREFIX):
            log.info("Skipping %s", key)
            continue
        chunks = read_chunks(s3.get_object(Bucket=bucket, Key=key)["Body"].read().decode("utf-8"))
        indexed, deleted = index_chunks(chunks)
        log.info("Indexed %s: %d chunks, %d stale removed, index %s", key, indexed, deleted,
                 settings.OPENSEARCH_INDEX)
        results.append({"input": key, "indexed": indexed, "deleted": deleted})
    return {"status": "ok", "indexed": results}
