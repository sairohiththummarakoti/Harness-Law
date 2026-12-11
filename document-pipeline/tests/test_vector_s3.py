"""S3 Vectors store (trial): metadata, filters, score scale, back matter, search dispatch (offline)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import rag_store  # noqa: E402
import settings  # noqa: E402
import vector_s3  # noqa: E402


class FakeS3Vectors:
    def __init__(self):
        self.puts, self.queries = [], []

    def put_vectors(self, vectorBucketName, indexName, vectors):
        self.puts.append(vectors)

    def query_vectors(self, **kw):
        self.queries.append(kw)
        return {"vectors": [
            {"key": "a::0000", "distance": 0.2, "metadata": {"text": "award", "headings": ["Exhibit C"], "pages": [5]}},
            {"key": "a::0001", "distance": 0.4, "metadata": {"text": "refs", "headings": ["References"], "pages": [20]}},
            {"key": "a::0002", "distance": 0.6, "metadata": {"text": "salary", "headings": ["Exhibit J"], "pages": [19]}},
        ]}


def chunk(i):
    return {"chunk_id": f"a::{i:04d}", "doc_id": "a", "user_id": "u1", "case": "c1", "file_id": "a",
            "chunk_index": i, "pages": [i + 1], "text": f"text {i}", "headings": ["H"], "file_name": "x.pdf",
            "labels": None, "source_key": "users/u1/x"}


def test_put_keeps_metadata_and_batches(monkeypatch):
    fake = FakeS3Vectors()
    monkeypatch.setattr(vector_s3, "_client", fake)
    vector_s3.put_chunks([chunk(i) for i in range(250)], [[0.1] * 4] * 250, batch=100)
    assert [len(b) for b in fake.puts] == [100, 100, 50]
    first = fake.puts[0][0]
    assert first["key"] == "a::0000" and first["data"]["float32"] == [0.1] * 4
    assert first["metadata"]["user_id"] == "u1" and first["metadata"]["text"] == "text 0"
    assert "labels" not in first["metadata"]                 # empty values are left out


def test_filter_is_limited_to_user_and_case():
    assert vector_s3.build_filter(user_ids=["u1"], case="c1") == {
        "$and": [{"user_id": {"$in": ["u1"]}}, {"case": {"$eq": "c1"}}]}
    assert vector_s3.build_filter(user_ids=["u1"]) == {"user_id": {"$in": ["u1"]}}


def test_query_uses_opensearch_score_scale_and_drops_back_matter(monkeypatch):
    fake = FakeS3Vectors()
    monkeypatch.setattr(vector_s3, "_client", fake)
    hits = vector_s3.query([0.1] * 4, k=2, user_ids=["u1"], back_matter=["References"])
    assert [h["chunk_id"] for h in hits] == ["a::0000", "a::0002"]
    assert hits[0]["score"] == 0.9                            # cosine distance 0.2 -> (1 + 0.8) / 2
    assert fake.queries[0]["topK"] == 4 and fake.queries[0]["filter"] == {"user_id": {"$in": ["u1"]}}


def test_user_without_access_sees_nothing(monkeypatch):
    monkeypatch.setattr(vector_s3, "_client", FakeS3Vectors())
    assert vector_s3.query([0.1], k=3, user_ids=[]) == []


def test_search_dispatches_to_s3_vectors(monkeypatch):
    fake = FakeS3Vectors()
    monkeypatch.setattr(vector_s3, "_client", fake)
    monkeypatch.setattr(settings, "VECTOR_STORE", "s3vectors")
    monkeypatch.setattr(rag_store, "embed", lambda q: [0.1] * 4)
    hits = rag_store.search("award?", k=2, include_back_matter=True, user_ids=["u1"], case="c1")
    assert [h["chunk_id"] for h in hits] == ["a::0000", "a::0001"]
    assert fake.queries[0]["filter"]["$and"][1] == {"case": {"$eq": "c1"}}


def test_indexing_writes_to_s3_vectors_and_clears_higher_chunk_numbers(monkeypatch):
    import indexer
    import worker
    fake = FakeS3Vectors()
    deleted = []
    fake.delete_vectors = lambda vectorBucketName, indexName, keys: deleted.extend(keys)
    monkeypatch.setattr(vector_s3, "_client", fake)
    monkeypatch.setattr(settings, "VECTOR_STORE", "s3vectors")
    monkeypatch.setattr(rag_store, "embed_many", lambda texts: [[0.1] * 4 for _ in texts])
    timer = worker.StepTimer()
    assert indexer.index_chunks([chunk(0), chunk(1)], timer=timer) == (2, 0)
    assert [v["key"] for v in fake.puts[0]] == ["a::0000", "a::0001"]
    assert deleted[0] == "a::0002" and len(deleted) == 500
    assert [s["step"] for s in timer.steps] == ["embed", "index"] and timer.steps[1]["store"] == "s3vectors"
