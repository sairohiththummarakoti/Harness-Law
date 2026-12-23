"""Amazon S3 Vectors as the vector store (trial next to OpenSearch Serverless).

Same vectors (Titan V2, 1024 numbers, cosine) and the same chunk metadata as the OpenSearch index.
Vector key = chunk_id, so re-indexing a document overwrites its chunks.

Filterable metadata (used in k-NN filters): user_id, case, doc_id, file_id, folder_id, chunk_index, pages.
Non-filterable metadata (returned with results only): text, headings, file_name, source_key, source_json,
total_chunks, token_count, has_table, labels.

Scores are returned on OpenSearch's cosine scale, (1 + cosine) / 2, so ASK_MIN_SCORE means the same thing
for both stores.
"""
import boto3

import settings

FILTERABLE = ("user_id", "case", "doc_id", "file_id", "folder_id", "chunk_index", "pages")
NON_FILTERABLE = ["text", "headings", "file_name", "source_key", "source_json", "total_chunks",
                  "token_count", "has_table", "labels"]
_client = None


def client():
    global _client
    if _client is None:
        _client = boto3.client("s3vectors", region_name=settings.AWS_REGION)
    return _client


def create_bucket_and_index(bucket=None, index=None):
    """Creates the vector bucket and index if they do not exist yet. Returns a list of what was created."""
    bucket, index = bucket or settings.S3V_BUCKET, index or settings.S3V_INDEX
    created = []
    try:
        client().create_vector_bucket(vectorBucketName=bucket)
        created.append(f"bucket {bucket}")
    except client().exceptions.ConflictException:
        pass
    try:
        client().create_index(vectorBucketName=bucket, indexName=index, dataType="float32",
                              dimension=settings.EMBED_DIMENSIONS, distanceMetric="cosine",
                              metadataConfiguration={"nonFilterableMetadataKeys": NON_FILTERABLE})
        created.append(f"index {index}")
    except client().exceptions.ConflictException:
        pass
    return created


def _metadata(chunk):
    meta = {}
    for key in FILTERABLE + tuple(NON_FILTERABLE):
        value = chunk.get(key)
        if value is None or value == [] or value == "":
            continue
        if isinstance(value, list):
            value = [v for v in value if v is not None]
        meta[key] = value
    return meta


def put_chunks(chunks, vectors, bucket=None, index=None, batch=100):
    """Writes chunk vectors with their metadata (key = chunk_id)."""
    bucket, index = bucket or settings.S3V_BUCKET, index or settings.S3V_INDEX
    items = [{"key": c["chunk_id"], "data": {"float32": [float(x) for x in v]}, "metadata": _metadata(c)}
             for c, v in zip(chunks, vectors)]
    for i in range(0, len(items), batch):
        client().put_vectors(vectorBucketName=bucket, indexName=index, vectors=items[i:i + batch])
    return len(items)


def delete_keys(keys, bucket=None, index=None, batch=500):
    bucket, index = bucket or settings.S3V_BUCKET, index or settings.S3V_INDEX
    keys = list(keys)
    for i in range(0, len(keys), batch):
        client().delete_vectors(vectorBucketName=bucket, indexName=index, keys=keys[i:i + batch])


def build_filter(doc_id=None, user_ids=None, case=None):
    clauses = []
    if user_ids is not None:
        clauses.append({"user_id": {"$in": list(user_ids)}})
    if case:
        clauses.append({"case": {"$eq": case}})
    if doc_id:
        clauses.append({"doc_id": {"$eq": doc_id}})
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else {"$and": clauses}


def query(vector, k=5, doc_id=None, include_back_matter=False, user_ids=None, case=None, bucket=None, index=None,
          back_matter=()):
    """Top-k chunks as dicts like OpenSearch hits: {"score", "chunk_id", "text", ...}."""
    bucket, index = bucket or settings.S3V_BUCKET, index or settings.S3V_INDEX
    if user_ids is not None and not list(user_ids):
        return []
    want = k if include_back_matter else min(k * 2, 100)   # back matter is dropped after the query
    args = {"vectorBucketName": bucket, "indexName": index, "queryVector": {"float32": [float(x) for x in vector]},
            "topK": want, "returnMetadata": True, "returnDistance": True}
    flt = build_filter(doc_id, user_ids, case)
    if flt:
        args["filter"] = flt
    hits = []
    for v in client().query_vectors(**args).get("vectors", []):
        meta = v.get("metadata", {}) or {}
        hit = {"score": 1 - v.get("distance", 0.0) / 2, "chunk_id": v["key"], **meta}
        if not include_back_matter:
            headings = " ".join(meta.get("headings") or [])
            if any(name in headings for name in back_matter):
                continue
        hits.append(hit)
    return hits[:k]
