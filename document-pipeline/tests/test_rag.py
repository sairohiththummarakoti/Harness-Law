"""Unit tests for the RAG indexer and search, with fake Bedrock and OpenSearch (offline)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import indexer  # noqa: E402
import rag_store  # noqa: E402
import settings  # noqa: E402


class FakeIndices:
    def __init__(self):
        self.created = {}

    def exists(self, index):
        return index in self.created

    def create(self, index, body):
        self.created[index] = body


class FakeOpenSearch:
    def __init__(self, existing_ids=()):
        self.indices = FakeIndices()
        self.existing_ids = set(existing_ids)
        self.searches = []

    def search(self, index, body):
        self.searches.append(body)
        if "knn" in body.get("query", {}):
            return {"hits": {"hits": [{"_id": "d::0000", "_score": 0.91,
                                       "_source": {"chunk_id": "d::0000", "text": "hit"}}]}}
        return {"hits": {"hits": [{"_id": i} for i in self.existing_ids]}}


def fake_vector(text):
    return [float(len(text) % 7)] * settings.EMBED_DIMENSIONS


def chunk(i, text="Aspirin inhibits COX-1.", doc="europepmc__paper"):
    return {"chunk_id": f"{doc}::{i:04d}", "doc_id": doc, "chunk_index": i, "total_chunks": 3,
            "text": text, "headings": ["Results"], "pages": [i + 1], "labels": ["text"],
            "has_table": False, "token_count": 6, "source_pdf": "s3://b/pdf/paper.pdf",
            "source_json": "s3://b/json/paper.json"}


def capture_bulk(monkeypatch):
    sent = []

    def fake_bulk(client, actions, **kwargs):
        sent.extend(actions)
        return len(sent), []
    monkeypatch.setattr(indexer.helpers, "bulk", fake_bulk)
    return sent


def test_index_mapping_matches_titan_v2():
    vec = rag_store.INDEX_BODY["mappings"]["properties"][rag_store.VECTOR_FIELD]
    assert vec["type"] == "knn_vector"
    assert vec["dimension"] == 1024
    assert vec["space_type"] == "cosinesimil"
    assert rag_store.INDEX_BODY["settings"]["index.knn"] is True


def test_indexing_creates_index_and_uses_chunk_id(monkeypatch):
    monkeypatch.setattr(rag_store, "embed_many", lambda texts: [fake_vector(t) for t in texts])
    sent = capture_bulk(monkeypatch)
    os_client = FakeOpenSearch()

    indexed, deleted = indexer.index_chunks([chunk(0), chunk(1), chunk(2)], os_client, "test-index")

    assert (indexed, deleted) == (3, 0)
    assert "test-index" in os_client.indices.created
    assert [a["_id"] for a in sent] == ["europepmc__paper::0000", "europepmc__paper::0001", "europepmc__paper::0002"]
    src = sent[0]["_source"]
    assert len(src[rag_store.VECTOR_FIELD]) == 1024
    assert src["source_pdf"] == "s3://b/pdf/paper.pdf" and src["headings"] == ["Results"]


def test_reindex_deletes_chunks_that_no_longer_exist(monkeypatch):
    monkeypatch.setattr(rag_store, "embed_many", lambda texts: [fake_vector(t) for t in texts])
    sent = capture_bulk(monkeypatch)
    old = {f"europepmc__paper::{i:04d}" for i in range(5)}        # paper used to have 5 chunks
    indexed, deleted = indexer.index_chunks([chunk(0), chunk(1)], FakeOpenSearch(old), "test-index")

    assert (indexed, deleted) == (2, 3)
    deletes = [a["_id"] for a in sent if a["_op_type"] == "delete"]
    assert deletes == ["europepmc__paper::0002", "europepmc__paper::0003", "europepmc__paper::0004"]


def test_indexing_records_embed_and_index_steps(monkeypatch):
    import worker
    monkeypatch.setattr(rag_store, "embed_many", lambda texts: [fake_vector(t) for t in texts])
    capture_bulk(monkeypatch)
    timer = worker.StepTimer()
    indexer.index_chunks([chunk(0), chunk(1)], FakeOpenSearch(), "test-index", timer=timer)
    assert [s["step"] for s in timer.steps] == ["embed", "index"]
    assert timer.steps[0]["chunks"] == 2 and all(s["end"] >= s["start"] for s in timer.steps)


def test_empty_chunks_are_skipped(monkeypatch):
    monkeypatch.setattr(rag_store, "embed_many", lambda texts: [fake_vector(t) for t in texts])
    sent = capture_bulk(monkeypatch)
    indexed, _ = indexer.index_chunks([chunk(0, text="  "), chunk(1)], FakeOpenSearch(), "test-index")
    assert indexed == 1 and [a["_id"] for a in sent] == ["europepmc__paper::0001"]


def test_search_builds_knn_query_with_optional_doc_filter(monkeypatch):
    monkeypatch.setattr(rag_store, "embed", fake_vector)
    os_client = FakeOpenSearch()
    hits = rag_store.search("What does aspirin inhibit?", k=3, doc_id="europepmc__paper",
                            os_client=os_client, index="test-index")
    body = os_client.searches[-1]
    knn = body["query"]["knn"][rag_store.VECTOR_FIELD]
    assert knn["k"] == 3 and len(knn["vector"]) == 1024
    assert knn["filter"]["bool"]["filter"] == [{"term": {"doc_id": "europepmc__paper"}}]
    assert body["_source"] == {"excludes": [rag_store.VECTOR_FIELD]}
    assert hits[0]["chunk_id"] == "d::0000" and hits[0]["score"] == 0.91


def test_read_chunks_parses_jsonl():
    raw = '{"chunk_id": "a::0000", "text": "x"}\n\n{"chunk_id": "a::0001", "text": "y"}\n'
    assert [c["chunk_id"] for c in indexer.read_chunks(raw)] == ["a::0000", "a::0001"]


def test_search_skips_back_matter_by_default(monkeypatch):
    monkeypatch.setattr(rag_store, "embed", fake_vector)
    os_client = FakeOpenSearch()
    rag_store.search("q", os_client=os_client, index="i")
    flt = os_client.searches[-1]["query"]["knn"][rag_store.VECTOR_FIELD]["filter"]["bool"]
    assert {"match_phrase": {"headings": "References"}} in flt["must_not"]
    assert "filter" not in flt

    rag_store.search("q", include_back_matter=True, os_client=os_client, index="i")
    assert "filter" not in os_client.searches[-1]["query"]["knn"][rag_store.VECTOR_FIELD]


def test_answer_numbers_sources_and_keeps_valid_citations(monkeypatch):
    import rag_answer
    hits = [{"score": 0.9, "chunk_id": "a::0001", "text": "Benznidazole is first-line for Chagas disease.",
             "headings": ["Introduction"], "pages": [2], "source_pdf": "s3://b/pdf/europepmc/PMC1_Chagas_drugs.pdf"},
            {"score": 0.8, "chunk_id": "a::0002", "text": "Nifurtimox is the alternative.",
             "headings": ["Introduction"], "pages": [3], "source_pdf": "s3://b/pdf/europepmc/PMC1_Chagas_drugs.pdf"}]
    monkeypatch.setattr(rag_store, "search", lambda *a, **k: hits)
    seen = {}

    def fake_llm(prompt, system=None, model_id=None):
        seen["prompt"] = prompt
        return "Benznidazole [1] and nifurtimox [2] are used; see also [7].", {"inputTokens": 50, "outputTokens": 12}
    monkeypatch.setattr(rag_answer, "call_llm", fake_llm)

    out = rag_answer.answer("What treats Chagas disease?")
    assert "[1] Document: PMC1 Chagas drugs | Section: Introduction | Pages: 2" in seen["prompt"]
    assert "[2] Document:" in seen["prompt"] and "Question: What treats Chagas disease?" in seen["prompt"]
    assert out["cited"] == [1, 2]          # [7] is not a real source and is dropped
    assert out["usage"]["inputTokens"] == 50


def test_answer_without_hits_does_not_call_llm(monkeypatch):
    import rag_answer
    monkeypatch.setattr(rag_store, "search", lambda *a, **k: [])
    monkeypatch.setattr(rag_answer, "call_llm", lambda *a, **k: (_ for _ in ()).throw(AssertionError("called")))
    assert rag_answer.answer("anything")["sources"] == []
