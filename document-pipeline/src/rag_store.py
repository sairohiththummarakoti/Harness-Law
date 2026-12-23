"""Shared RAG helpers: embeddings (Amazon Bedrock) and the vector index (OpenSearch Serverless).

Embeddings: Amazon Titan Text Embeddings V2, 1024 dimensions, normalized.
Index: one document per chunk, document ID = chunk_id (NextGen collections
support custom IDs), so re-indexing a paper overwrites its chunks.
"""
import json
import logging
from concurrent.futures import ThreadPoolExecutor

import boto3
from botocore.config import Config

import settings

log = logging.getLogger(__name__)

VECTOR_FIELD = "embedding"

# Fields stored next to the vector, so every hit can be traced to its source.
INDEX_BODY = {
    "settings": {"index.knn": True},
    "mappings": {
        "properties": {
            VECTOR_FIELD: {
                "type": "knn_vector",
                "dimension": settings.EMBED_DIMENSIONS,
                "space_type": "cosinesimil",
            },
            "chunk_id": {"type": "keyword"},
            "doc_id": {"type": "keyword"},
            "chunk_index": {"type": "integer"},
            "total_chunks": {"type": "integer"},
            "text": {"type": "text"},
            "headings": {"type": "text"},
            "pages": {"type": "integer"},
            "labels": {"type": "keyword"},
            "has_table": {"type": "boolean"},
            "token_count": {"type": "integer"},
            "source_pdf": {"type": "keyword"},
            "source_json": {"type": "keyword"},
            "user_id": {"type": "keyword"},
            "case": {"type": "keyword"},
            "file_id": {"type": "keyword"},
            "folder_id": {"type": "keyword"},
            "file_name": {"type": "keyword"},
            "source_key": {"type": "keyword"},
        }
    },
}

_bedrock = None
_client = None


# ---------- embeddings ----------

def bedrock():
    global _bedrock
    if _bedrock is None:
        _bedrock = boto3.client(
            "bedrock-runtime", region_name=settings.AWS_REGION,
            config=Config(retries={"max_attempts": 10, "mode": "adaptive"}),
        )
    return _bedrock


def embed(text):
    """One text -> list of floats (Titan Text Embeddings V2)."""
    body = {"inputText": text, "dimensions": settings.EMBED_DIMENSIONS, "normalize": True}
    resp = bedrock().invoke_model(modelId=settings.EMBED_MODEL_ID, body=json.dumps(body),
                                  contentType="application/json", accept="application/json")
    return json.loads(resp["body"].read())["embedding"]


def embed_many(texts, workers=None):
    """Embeds texts in parallel; keeps the input order."""
    with ThreadPoolExecutor(max_workers=workers or settings.EMBED_WORKERS) as pool:
        return list(pool.map(embed, texts))


# ---------- OpenSearch ----------

def client():
    """OpenSearch client signed with the caller's AWS credentials (service 'aoss')."""
    global _client
    if _client is None:
        from opensearchpy import AWSV4SignerAuth, OpenSearch, RequestsHttpConnection

        if not settings.OPENSEARCH_ENDPOINT:
            raise RuntimeError("OPENSEARCH_ENDPOINT is not set")
        host = settings.OPENSEARCH_ENDPOINT.replace("https://", "").rstrip("/")
        auth = AWSV4SignerAuth(boto3.Session().get_credentials(), settings.AWS_REGION, "aoss")
        _client = OpenSearch(hosts=[{"host": host, "port": 443}], http_auth=auth, use_ssl=True,
                             verify_certs=True, connection_class=RequestsHttpConnection,
                             pool_maxsize=20, timeout=60)
    return _client


def ensure_index(os_client=None, index=None):
    os_client = os_client or client()
    index = index or settings.OPENSEARCH_INDEX
    if not os_client.indices.exists(index=index):
        os_client.indices.create(index=index, body=INDEX_BODY)
        log.info("Created index %s", index)


def existing_chunk_ids(doc_id, os_client=None, index=None):
    """IDs already indexed for a document (used to remove chunks that no longer exist)."""
    os_client = os_client or client()
    resp = os_client.search(index=index or settings.OPENSEARCH_INDEX, body={
        "size": 10000, "_source": False,
        "query": {"term": {"doc_id": doc_id}},
    })
    return {hit["_id"] for hit in resp["hits"]["hits"]}


# Sections that are rarely evidence but match many keywords (reference lists etc.).
BACK_MATTER = ["References", "Bibliography", "Abbreviations", "Acknowledgements", "Acknowledgments",
               "Author Contributions", "Funding", "Conflicts of Interest", "Conflict of Interest",
               "Declaration of Competing Interest", "Data Availability", "Supplementary Materials"]


def search_filter(doc_id=None, include_back_matter=False, user_ids=None, case=None):
    """k-NN pre-filter: optional user(s), case and document; skip back-matter sections by default.

    user_ids must come from the authenticated session on the server (never from the browser):
    an applicant passes only their own ID, an attorney their clients' IDs, an admin None (all).
    """
    clauses = {}
    filters = []
    if user_ids is not None:
        filters.append({"terms": {"user_id": list(user_ids)}})
    if case:
        filters.append({"term": {"case": case}})
    if doc_id:
        filters.append({"term": {"doc_id": doc_id}})
    if filters:
        clauses["filter"] = filters
    if not include_back_matter:
        clauses["must_not"] = [{"match_phrase": {"headings": name}} for name in BACK_MATTER]
    return {"bool": clauses} if clauses else None


def search(question, k=5, doc_id=None, include_back_matter=False, os_client=None, index=None,
           user_ids=None, case=None):
    """Top-k chunks for a question, optionally limited to user(s), a case or one document."""
    if user_ids is not None and not list(user_ids):
        return []                      # a user with no allowed clients sees nothing
    if settings.VECTOR_STORE == "s3vectors":
        import vector_s3
        return vector_s3.query(embed(question), k, doc_id, include_back_matter, user_ids, case,
                               back_matter=BACK_MATTER)
    knn = {"vector": embed(question), "k": k}
    flt = search_filter(doc_id, include_back_matter, user_ids, case)
    if flt:
        knn["filter"] = flt
    resp = (os_client or client()).search(index=index or settings.OPENSEARCH_INDEX, body={
        "size": k,
        "_source": {"excludes": [VECTOR_FIELD]},
        "query": {"knn": {VECTOR_FIELD: knn}},
    })
    return [{"score": h["_score"], **h["_source"]} for h in resp["hits"]["hits"]]
