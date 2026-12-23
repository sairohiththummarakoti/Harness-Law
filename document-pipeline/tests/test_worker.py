"""evidence-worker tests: portal key parsing, routing, outputs, tags and failures (offline)."""
import json
import os
import sys

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import pytest  # noqa: E402
from docling_core.types.doc import DocItemLabel, DoclingDocument  # noqa: E402

import evidence_paths as paths  # noqa: E402
import rag_store  # noqa: E402
import worker  # noqa: E402

USER = "705f52e6aaa9007fcb6f50c512a65a553adfd37f37668198c4505b701e373031"
FOLDER = "b96f35df3af8024f9e8673874a4bb0716f6f2e3c16e2f9c9890e5e3cdbdbf478"
UPLOAD_HASH = "5f40b5d9a479ae8338dcc5ecce08ec6dfb447dd98cadd48c658db4068a37c7b2"
PDF_KEY = (f"users/{USER}/test_eb1/files/{FOLDER}/upload-5f40b5d9a479ae8338dcc5ecce08ec6dfb447dd98cadd48c658db4068a37c7b2"
           "-Unit1-Pem.pdf")
DOCX_KEY = PDF_KEY.replace("Unit1-Pem.pdf", "letter.docx")


class FakeS3:
    def __init__(self):
        self.puts, self.tags, self.downloads = {}, [], []
        self.current, self.put_tagging = {}, {}

    def get_object(self, Bucket, Key, Range=None):
        import io
        head = b"ID3\x04" if Key.endswith(".mp3") else b"%PDF-1.4"
        return {"Body": io.BytesIO(head)}

    def download_file(self, bucket, key, local):
        self.downloads.append(key)
        open(local, "wb").write(b"%PDF-1.4 fake")

    def get_object_tagging(self, Bucket, Key):
        return {"TagSet": [{"Key": k, "Value": v} for k, v in self.current.get(Key, {}).items()]}

    def put_object(self, Bucket, Key, Body, ContentType, Tagging=None):
        if Tagging:
            self.put_tagging[Key] = Tagging
        self.puts[Key] = Body

    def put_object_tagging(self, Bucket, Key, Tagging):
        self.tags.append((Key, {t["Key"]: t["Value"] for t in Tagging["TagSet"]}))
        self.current[Key] = self.tags[-1][1]


@pytest.fixture
def env(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(worker, "s3", fake)
    monkeypatch.setattr(worker, "_converters", {True: object(), False: object()})   # models count as loaded
    monkeypatch.setattr(worker.settings, "OCR_ROUTING", False)   # classify.py is tested in test_classify.py

    def fake_convert(local, ext, ocr=None):
        d = DoclingDocument(name="x")
        d.add_heading("Recommendation letter", level=1)
        d.add_text(label=DocItemLabel.TEXT, text="Dr. Raman judged the 2025 Medical AI Challenge.")
        return d
    monkeypatch.setattr(worker, "convert", fake_convert)
    monkeypatch.setattr(worker.chunker, "chunk_document",
                        lambda doc: [{"text": "Dr. Raman judged the 2025 Medical AI Challenge.", "headings": ["Recommendation letter"],
                                      "pages": [1], "labels": ["text"], "has_table": False, "overlap_tokens": 0, "token_count": 12}])
    indexed = {}

    def fake_index(chunks, os_client=None, index=None, timer=None):
        indexed["chunks"], indexed["index"] = chunks, index
        return len(chunks), 0
    monkeypatch.setattr(worker.indexer, "index_chunks", fake_index)
    return fake, indexed


def sqs_event(*keys, size=1000):
    return {"Records": [{"messageId": f"m{i}", "body": json.dumps({"Records": [
        {"s3": {"bucket": {"name": "harnesslaw-prod-evidence"}, "object": {"key": k, "size": size}}}]})}
        for i, k in enumerate(keys)]}


def test_parse_portal_upload_key():
    info = paths.parse_upload_key(PDF_KEY)
    assert info["user_id"] == USER and info["case"] == "test_eb1" and info["folder_id"] == FOLDER and info["file_id"] == UPLOAD_HASH
    assert info["file_name"] == "Unit1-Pem.pdf" and info["extension"] == "pdf"
    assert paths.derived_key(info, "chunks.jsonl") == f"derived/users/{USER}/test_eb1/files/{FOLDER}/upload-{UPLOAD_HASH}/chunks.jsonl"


@pytest.mark.parametrize("key", [
    f"users/{USER}/test_eb1/files/{FOLDER}/derived/upload-{UPLOAD_HASH}/chunks.jsonl",   # our own output (old place)
    f"derived/users/{USER}/test_eb1/files/{FOLDER}/upload-{UPLOAD_HASH}/chunks.jsonl",   # our own output
    "users/healthcheck/upload-test-1796267994877.txt",              # portal healthcheck
    "cases/abc/whatever.pdf",                                       # other prefix
])
def test_non_uploads_are_skipped(key):
    assert paths.parse_upload_key(key) is None


def test_pdf_upload_writes_derived_files_indexes_and_tags(env):
    fake, indexed = env
    out = worker.handler(sqs_event(PDF_KEY), None)
    assert out == {"batchItemFailures": []}
    folder = f"derived/users/{USER}/test_eb1/files/{FOLDER}/upload-{UPLOAD_HASH}/"
    assert set(fake.puts) == {folder + "document.txt", folder + "docling.json", folder + "chunks.jsonl",
                              folder + "timings.json"}
    assert b"Medical AI Challenge" in fake.puts[folder + "document.txt"]
    chunk = json.loads(fake.puts[folder + "chunks.jsonl"].splitlines()[0])
    assert chunk["user_id"] == USER and chunk["case"] == "test_eb1" and chunk["file_name"] == "Unit1-Pem.pdf"
    assert chunk["chunk_id"] == f"{UPLOAD_HASH}::0000" and chunk["source_key"] == PDF_KEY
    assert indexed["index"] == "evidence-chunks" and indexed["chunks"][0]["user_id"] == USER
    assert fake.tags[0] == (PDF_KEY, {"pipeline-status": "processing"})
    assert fake.tags[-1] == (PDF_KEY, {"pipeline-status": "indexed", "chunks": "1"})
    timings = json.loads(fake.puts[folder + "timings.json"])
    assert [s["step"] for s in timings["steps"]] == ["download", "docling_convert", "write_txt", "write_json",
                                                     "chunk", "write_jsonl"]
    assert all(s["end"] >= s["start"] for s in timings["steps"]) and timings["chunks"] == 1


def test_docx_is_supported(env):
    fake, _ = env
    worker.handler(sqs_event(DOCX_KEY), None)
    assert fake.tags[-1][1]["pipeline-status"] == "indexed"


def test_derived_files_and_test_events_do_nothing(env):
    fake, _ = env
    derived = f"users/{USER}/test_eb1/files/{FOLDER}/derived/upload-{UPLOAD_HASH}/docling.json"
    event = sqs_event(derived)
    event["Records"].append({"messageId": "t", "body": json.dumps({"Event": "s3:TestEvent"})})
    assert worker.handler(event, None) == {"batchItemFailures": []}
    assert fake.puts == {} and fake.tags == [] and fake.downloads == []


def test_unsupported_type_is_tagged_not_retried(env):
    fake, _ = env
    key = PDF_KEY.replace("Unit1-Pem.pdf", "voice-note.mp3")
    assert worker.handler(sqs_event(key), None) == {"batchItemFailures": []}
    assert fake.tags == [(key, {"pipeline-status": "unsupported", "pipeline-reason": "file type .mp3"})]


def test_pdf_whose_name_lost_its_extension_is_still_converted(env):
    fake, _ = env
    key = PDF_KEY.replace("Unit1-Pem.pdf", "2022_Bhardwaj_BTH-Behavior-Based-Structured-Threat-Hunting-Framework-to-An_W4296")
    assert worker.handler(sqs_event(key), None) == {"batchItemFailures": []}
    assert fake.tags[-1][1]["pipeline-status"] == "indexed"
    assert fake.downloads == [key]


def test_conversion_error_is_tagged_and_retried(env, monkeypatch):
    fake, _ = env
    monkeypatch.setattr(worker, "convert", lambda *a: (_ for _ in ()).throw(ValueError("corrupt file")))
    out = worker.handler(sqs_event(PDF_KEY), None)
    assert out == {"batchItemFailures": [{"itemIdentifier": "m0"}]}
    assert fake.tags[-1][1]["pipeline-status"] == "failed" and "corrupt file" in fake.tags[-1][1]["pipeline-reason"]
    assert any(k.startswith("derived/") and k.endswith(f"upload-{UPLOAD_HASH}/error.json") for k in fake.puts)


def test_search_is_limited_to_allowed_users(monkeypatch):
    from test_rag import FakeOpenSearch, fake_vector
    monkeypatch.setattr(rag_store, "embed", fake_vector)
    os_client = FakeOpenSearch()
    rag_store.search("judging evidence", user_ids=[USER], case="test_eb1", os_client=os_client, index="i")
    flt = os_client.searches[-1]["query"]["knn"][rag_store.VECTOR_FIELD]["filter"]["bool"]["filter"]
    assert {"terms": {"user_id": [USER]}} in flt and {"term": {"case": "test_eb1"}} in flt
    assert rag_store.search("q", user_ids=[], os_client=os_client, index="i") == []   # no clients -> nothing


def test_two_files_in_one_folder_do_not_overwrite_each_other():
    """The portal shares one folder ID across a folder; each upload must keep its own chunks and outputs."""
    other = PDF_KEY.replace(UPLOAD_HASH, "a" * 64).replace("Unit1-Pem.pdf", "award.pdf")
    a, b = paths.parse_upload_key(PDF_KEY), paths.parse_upload_key(other)
    assert a["folder_id"] == b["folder_id"]
    assert a["file_id"] != b["file_id"]
    assert paths.derived_key(a, "chunks.jsonl") != paths.derived_key(b, "chunks.jsonl")
    ca = worker.chunk_records([{"text": "x"}], a, "bkt", PDF_KEY)[0]
    cb = worker.chunk_records([{"text": "x"}], b, "bkt", other)[0]
    assert ca["chunk_id"] != cb["chunk_id"] and ca["doc_id"] != cb["doc_id"]


def test_purge_tag_is_kept_and_copied_to_derived_files(env):
    fake, _ = env
    fake.current[PDF_KEY] = {"harness-purge": "true"}
    worker.handler(sqs_event(PDF_KEY), None)
    assert fake.tags[-1][1] == {"harness-purge": "true", "pipeline-status": "indexed", "chunks": "1"}
    assert fake.put_tagging and set(fake.put_tagging.values()) == {"harness-purge=true"}
    assert len(fake.put_tagging) == 4     # document.txt, docling.json, chunks.jsonl, timings.json


@pytest.mark.parametrize("pdf_type", ["native", "scanned", "hybrid"])
def test_pdfs_are_classified_then_converted(env, monkeypatch, pdf_type):
    import classify
    fake, _ = env
    monkeypatch.setattr(worker.settings, "OCR_ROUTING", True)
    monkeypatch.setattr(classify, "classify_pdf", lambda path: {"pdf_type": pdf_type, "text_pages": 1,
                                                                "scanned_pages": 0, "empty_pages": 0,
                                                                "scanned_page_numbers": []})
    seen = {}

    def fake_convert_pdf(bucket, key, local, info, pdf_class, timer):
        seen["type"] = pdf_class["pdf_type"]
        return _doc()
    monkeypatch.setattr(worker, "convert_pdf", fake_convert_pdf)
    worker.handler(sqs_event(PDF_KEY), None)
    assert seen["type"] == pdf_type
    folder = f"derived/users/{USER}/test_eb1/files/{FOLDER}/upload-{UPLOAD_HASH}/"
    steps = json.loads(fake.puts[folder + "timings.json"])["steps"]
    assert steps[1]["step"] == "classify" and steps[1]["pdf_type"] == pdf_type


def _doc():
    d = DoclingDocument(name="x")
    d.add_text(label=DocItemLabel.TEXT, text="Dr. Raman judged the 2025 Medical AI Challenge.")
    return d


def test_sniff_extension():
    assert paths.sniff_extension(b"%PDF-1.7") == "pdf"
    assert paths.sniff_extension(b"\x89PNG\r\n") == "png"
    assert paths.sniff_extension(b"PK\x03\x04") is None      # docx/xlsx/pptx: not guessed
