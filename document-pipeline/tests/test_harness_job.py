"""Harness document requests from the portal (src/harness_job.py), offline: fake S3, fake models."""
import io
import json
import os
import sys
from pathlib import Path

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "distill"))

import harness_job  # noqa: E402

OWNER = "a" * 64
FOLDER = "b" * 64
OTHER_FOLDER = "c" * 64
KEY = f"users/{OWNER}/harness-requests/0b6a6c2e-1111-4222-8333-444455556666.json"
BUCKET = "harnesslaw-prod-evidence"

PAPER = ("Comparison of IoT Communication Protocols Using Anomaly Detection\n"
         "Akashdeep Bhardwaj, Keshav Kaushik and Salil Bharany\n"
         "Processes 2022, 10, 1952. https://doi.org/10.3390/pr10101952\n" + "We compare protocols. " * 30)
RECORD = {"publication_type": "journal_article", "title": "Comparison of IoT Communication Protocols Using Anomaly Detection",
          "authors": ["Akashdeep Bhardwaj", "Keshav Kaushik", "Salil Bharany"], "beneficiary_position": 2,
          "corresponding_author": None, "orcid": None, "affiliation": None, "venue": "Processes", "volume": "10",
          "issue": None, "article_number_or_pages": "1952", "issue_year": 2022, "first_online": None,
          "doi": "10.3390/pr10101952", "contribution_roles": [], "research_question": "How do protocols compare?",
          "method": "Simulation.", "results": ["We compare protocols."], "data_statement": None, "retracted": False,
          "quotes": [{"field": "title", "quote": "Comparison of IoT Communication Protocols"}]}


class FakeS3:
    def __init__(self):
        self.objects, self.uploads = {}, {}

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise KeyError(Key)
        body = self.objects[Key]
        return {"Body": io.BytesIO(body if isinstance(body, bytes) else body.encode())}

    def put_object(self, Bucket, Key, Body, ContentType, Tagging=None):
        self.objects[Key] = Body

    def upload_file(self, path, bucket, key, ExtraArgs):
        self.uploads[key] = Path(path).read_bytes()

    def get_paginator(self, name):
        objects = self.objects

        class P:
            def paginate(self, Bucket, Prefix):
                yield {"Contents": [{"Key": k} for k in sorted(objects) if k.startswith(Prefix)]}
        return P()


def setup(fake, folder=FOLDER, beneficiary="Keshav Kaushik", papers=1):
    fake.objects[KEY] = json.dumps({"folderIdentity": folder, "folderName": "Papers", "beneficiary": beneficiary})
    for i in range(papers):
        chunk = {"doc_id": f"upload-{i}", "file_name": f"paper{i}.pdf", "text": PAPER, "chunk_index": 0}
        base = f"derived/users/{OWNER}/Papers/files/{FOLDER}/upload-{i}"
        fake.objects[f"{base}/chunks.jsonl"] = json.dumps(chunk) + "\n"
    # another folder of the same user must not be read
    fake.objects[f"derived/users/{OWNER}/Other/files/{OTHER_FOLDER}/upload-x/chunks.jsonl"] = json.dumps(
        {"doc_id": "upload-x", "file_name": "x.pdf", "text": "Other " * 100}) + "\n"


def index(fake):
    return json.loads(fake.objects[f"users/{OWNER}/harness-documents/index.json"])["documents"]


def writer(message):
    return json.dumps({"authorship": "Keshav Kaushik is the second of three authors.",
                       "scholarly_work": "The study compares protocols."}), {}


def test_request_key_shape():
    assert harness_job.is_request(KEY)
    assert not harness_job.is_request(f"users/{OWNER}/Papers/files/{FOLDER}/upload-1-a.pdf")
    assert not harness_job.is_request("users/short/harness-requests/x.json")


def test_harness_model_record_makes_the_pdf(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake)
    seen = []

    def student(system, user):
        seen.append(user)
        return json.dumps(RECORD)

    def teacher(message):
        raise AssertionError("Ergo is only the fallback")

    status = harness_job.run(BUCKET, KEY, student=student, teacher=teacher, writer=writer, openalex=lambda doi: False)
    assert status == "harness-document"
    entry = index(fake)[0]
    assert entry["status"] == "ready" and entry["papers"] == 1 and entry["extracted"] == {"harness": 1, "ergo": 0, "unread": 0}
    assert fake.uploads[f"users/{OWNER}/harness-documents/{entry['file']}"][:4] == b"%PDF"
    assert len(seen) == 1 and seen[0].startswith("Beneficiary: Keshav Kaushik") and "Other Other" not in seen[0]


def test_bad_harness_record_falls_back_to_ergo_and_openalex_flags_retraction(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake, papers=2)
    invented = {**RECORD, "title": "A title that is not in the paper"}
    calls = []

    def teacher(message):
        calls.append(message)
        return json.dumps(RECORD), {}

    status = harness_job.run(BUCKET, KEY, student=lambda s, u: json.dumps(invented), teacher=teacher, writer=writer,
                             openalex=lambda doi: len(calls) == 2)          # second paper retracted per OpenAlex
    assert status == "harness-document" and len(calls) == 2
    entry = index(fake)[0]
    assert entry["extracted"]["ergo"] == 2 and entry["papers"] >= 1


def test_sub_folders_are_read(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake, folder="d" * 64)                       # nothing directly in the folder ...
    req = json.loads(fake.objects[KEY]); req["folderIdentities"] = ["d" * 64, FOLDER]   # ... the papers are in a sub-folder
    fake.objects[KEY] = json.dumps(req)
    assert harness_job.run(BUCKET, KEY, student=lambda s, u: json.dumps(RECORD), teacher=lambda m: ("", {}),
                           writer=writer, openalex=lambda d: False) == "harness-document"
    assert index(fake)[0]["papers"] == 1


def test_failures_are_reported_not_raised(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake, folder="d" * 64)                                           # folder with no processed files
    assert harness_job.run(BUCKET, KEY, student=None, teacher=lambda m: ("", {}), writer=writer,
                           openalex=lambda d: None) == "harness-failed"
    entry = index(fake)[0]
    assert entry["status"] == "failed" and "No processed papers" in entry["error"]

    fake2 = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake2)
    setup(fake2, beneficiary="")
    assert harness_job.run(BUCKET, KEY, teacher=lambda m: ("", {}), writer=writer, openalex=lambda d: None) == "harness-failed"
    assert "applicant's name" in index(fake2)[0]["error"]


def test_time_limit_uses_plain_paragraphs(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake)

    def no_writer(message):
        raise AssertionError("no time left: the writer must not be called")

    assert harness_job.run(BUCKET, KEY, remaining_ms=lambda: 60_000, student=lambda s, u: json.dumps(RECORD),
                           teacher=lambda m: ("", {}), writer=no_writer, openalex=lambda d: False) == "harness-document"


def test_worker_routes_requests_to_the_job(monkeypatch):
    import worker
    called = []
    monkeypatch.setattr(worker.harness_job, "run", lambda bucket, key, remaining_ms: called.append(key) or "harness-document")
    assert worker.process(BUCKET, KEY) == "harness-document" and called == [KEY]


def test_pdf_without_truetype_fonts(monkeypatch, tmp_path):
    """Lambda has no TrueType fonts: curly quotes, dashes and ellipses must still render (built-in font)."""
    import harness_document as hd
    monkeypatch.setattr(hd, "FONT_CANDIDATES", [])
    rec = {**RECORD, "title": "Blockchain — a “modern” perspective…", "quotes": [{"field": "title", "quote": "‘x’ – y"}]}
    use = [{"rec": rec, "id": "A01", "file_name": "p.pdf",
            "paras": {"authorship": "Dr. Kaushik — first author.", "scholarly_work": "It “works”…"}}]
    pages = hd.make_pdf(use, [], "Keshav Kaushik", tmp_path / "x.pdf")
    assert pages >= 3 and (tmp_path / "x.pdf").read_bytes()[:4] == b"%PDF"
