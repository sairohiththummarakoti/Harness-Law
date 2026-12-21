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
import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def no_real_models(monkeypatch):
    """Tests pass their own fake models; never build a real Bedrock client."""
    monkeypatch.setattr(harness_job, "CLASSIFIER", "none")
    monkeypatch.setattr(harness_job, "TEACHER", "none")
    monkeypatch.setattr(harness_job, "WRITER", "plain")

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

    def head_object(self, Bucket, Key):
        if Key not in self.objects:
            raise KeyError(Key)
        return {}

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
    assert entry["status"] == "ready" and entry["papers"] == 1 and entry["extracted"] == {"articles": 1, "other": 0, "unread": 0}
    assert entry["title"] == "Authorship of scholarly articles — Keshav Kaushik" and entry["criterion"] == "Criterion vi"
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
    assert entry["extracted"]["articles"] == 2 and entry["papers"] == 1     # the retracted one is not relied upon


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
    assert entry["status"] == "failed" and "No processed documents" in entry["error"]

    fake2 = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake2)
    setup(fake2)
    req = json.loads(fake2.objects[KEY]); req["folderIdentity"] = "not-a-hash"; fake2.objects[KEY] = json.dumps(req)
    assert harness_job.run(BUCKET, KEY, writer=writer, openalex=lambda d: None) == "harness-failed"
    assert "Choose a folder" in index(fake2)[0]["error"]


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


def test_harness_only_by_default_lists_unreadable_papers(monkeypatch):
    """Defaults: no Ergo fallback, paragraphs built by code (fast, nothing outside our model)."""
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake, papers=2)
    answers = iter([json.dumps(RECORD), "not json"])
    assert harness_job.run(BUCKET, KEY, student=lambda s, u: next(answers), openalex=lambda d: False) == "harness-document"
    entry = index(fake)[0]
    assert entry["extracted"] == {"articles": 1, "other": 0, "unread": 1} and entry["papers"] == 1


def test_keep_warm_ping(monkeypatch):
    monkeypatch.setattr(harness_job, "HARNESS_MODEL_ARN", "")
    assert harness_job.keep_warm() == {"warm_harness": "no model"}
    import worker
    monkeypatch.setattr(worker.harness_job, "keep_warm", lambda: {"warm_harness": "warm"})
    assert worker.handler({"warm_harness": True}, None) == {"warm_harness": "warm"}


AWARD = ("Certificate of Excellence\nIEEE Computer Society\nThis certifies that Keshav Kaushik received the "
         "Best Paper Award at the 2023 International Conference on Cyber Security, held 12 March 2023. " * 3)
PRESS = "The Tribune. Young researcher Keshav Kaushik builds tools against cyber crime, writes reporter. " * 5
OTHER = "Invoice 4411 for office chairs, paid in full. " * 10


def put_docs(fake, docs):
    for i, (name, text) in enumerate(docs):
        base = f"derived/users/{OWNER}/Papers/files/{FOLDER}/upload-{i}"
        fake.objects[f"{base}/chunks.jsonl"] = json.dumps({"doc_id": f"upload-{i}", "file_name": name, "text": text}) + "\n"


def classifier_for(answers):
    def ask(message):
        for marker, rec in answers.items():
            if marker in message:
                return json.dumps(rec), {}
        return json.dumps({"criterion": "none", "facts": []}), {}
    return ask


def test_any_eb1a_evidence_gets_its_own_section(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    fake.objects[KEY] = json.dumps({"folderIdentity": FOLDER, "folderName": "Evidence", "beneficiary": "Keshav Kaushik"})
    put_docs(fake, [("paper.pdf", PAPER), ("award.pdf", AWARD), ("tribune.pdf", PRESS), ("invoice.pdf", OTHER)])
    award = {"criterion": "awards", "document_type": "award certificate", "title": "Certificate of Excellence",
             "issuer": "IEEE Computer Society", "date": "12 March 2023", "beneficiary_named": True,
             "facts": [{"fact": "Received the Best Paper Award in 2023.", "quote": "received the Best Paper Award"},
                       {"fact": "Won 5 awards.", "quote": "Best Paper Award"}],          # 5 is not in the text: dropped
             "summary": "The IEEE Computer Society certifies a Best Paper Award (2023)."}
    press = {"criterion": "published_material", "document_type": "press article", "title": "The Tribune",
             "issuer": "The Tribune", "beneficiary_named": True,
             "facts": [{"fact": "Profiled for tools against cyber crime.", "quote": "builds tools against cyber crime"}],
             "summary": "A newspaper profile."}

    def student(system, user):            # the article model answers for the paper only
        return json.dumps(RECORD) if "Comparison of IoT" in user else "{}"

    status = harness_job.run(BUCKET, KEY, student=student, writer=None, openalex=lambda d: False,
                             classifier=classifier_for({"Certificate of Excellence": award, "The Tribune": press}))
    assert status == "harness-document"
    entry = index(fake)[0]
    assert {k: v for k, v in entry["sections"].items() if k != "other"} == {"awards": 1, "published_material": 1, "scholarly_articles": 1}
    assert entry["title"] == "EB-1A evidence summary — Keshav Kaushik" and entry["criterion"] == "Criteria i, iii, vi"
    assert entry["extracted"] == {"articles": 1, "other": 3, "unread": 0}
    assert entry["sections"].get("other") is None or entry["sections"]["other"] == 1      # the invoice is summarized
    pdf = fake.uploads[f"users/{OWNER}/harness-documents/{entry['file']}"]
    assert pdf[:4] == b"%PDF"


def test_evidence_checks():
    import evidence_document as ed
    rec, _ = ed.check({"criterion": "awards", "title": "Certificate of Excellence", "beneficiary_named": True,
                       "issuer": "Made-up Society", "facts": [{"fact": "Won in 2023", "quote": "invented quote"}],
                       "summary": "Won 9 times."}, AWARD, "Keshav Kaushik")
    assert rec["facts"] == [] and rec["issuer"] is None and rec["summary"] == ""
    rec, _ = ed.check({"criterion": "awards", "beneficiary_named": True, "facts": []}, OTHER, "Keshav Kaushik")
    assert rec["beneficiary_named"] is False                 # the name is not in the document
    assert ed.check({"criterion": "lottery"}, AWARD, "K K")[0] is None


BOOK = ("Organic Chemistry, Second Edition. Chapter 1: Structure and Bonding. Carbon forms four bonds. "
        "Alkanes are saturated hydrocarbons with the formula CnH2n+2. ") * 8


def test_any_document_no_name_no_question(monkeypatch):
    """A chemistry book, no applicant name: still a document, headed by the book itself."""
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    fake.objects[KEY] = json.dumps({"folderIdentity": FOLDER, "folderName": "Chemistry", "beneficiary": ""})
    put_docs(fake, [("organic.pdf", BOOK)])
    book = {"criterion": "none", "document_type": "textbook", "title": "Organic Chemistry, Second Edition",
            "beneficiary_named": False, "summary": "An introductory organic chemistry textbook; chapter 1 covers bonding.",
            "facts": [{"fact": "Alkanes are saturated hydrocarbons.", "quote": "Alkanes are saturated hydrocarbons"}]}
    status = harness_job.run(BUCKET, KEY, student=lambda s, u: "{}", openalex=lambda d: False,
                             classifier=classifier_for({"Organic Chemistry": book}))
    assert status == "harness-document"
    entry = index(fake)[0]
    assert entry["title"] == "Document summary — Organic Chemistry, Second Edition" and entry["criterion"] == "textbook"
    assert entry["file"].startswith("harness-chemistry-") and entry["papers"] == 1


def test_stop_button(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    monkeypatch.setattr(harness_job, "WORKERS", 1)             # one at a time: the test is deterministic
    setup(fake, papers=3)
    calls = []

    def student(system, user):                  # the user presses Stop while the first document is read
        calls.append(1)
        fake.objects[KEY[:-5] + ".cancel"] = "{}"
        return json.dumps(RECORD)

    assert harness_job.run(BUCKET, KEY, student=student, openalex=lambda d: False) == "harness-stopped"
    entry = index(fake)[0]
    assert entry["status"] == "cancelled" and "file" not in entry
    assert len(calls) < 3                        # the remaining documents were skipped
    assert not fake.uploads                      # no PDF


def test_stopped_before_it_started(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    setup(fake)
    fake.objects[KEY[:-5] + ".cancel"] = "{}"
    assert harness_job.run(BUCKET, KEY, student=lambda s, u: json.dumps(RECORD), openalex=lambda d: False) == "harness-stopped"


def test_v2_one_model_does_everything(monkeypatch):
    """HARNESS_CLASSIFIER=harness and HARNESS_WRITER=harness: every call goes to the Harness model."""
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    monkeypatch.setattr(harness_job, "CLASSIFIER", "harness")
    monkeypatch.setattr(harness_job, "WRITER", "harness")
    fake.objects[KEY] = json.dumps({"folderIdentity": FOLDER, "folderName": "Evidence", "beneficiary": "Keshav Kaushik"})
    put_docs(fake, [("paper.pdf", PAPER), ("award.pdf", AWARD)])
    award = {"criterion": "awards", "document_type": "award certificate", "title": "Certificate of Excellence",
             "beneficiary_named": True, "facts": [{"fact": "Best Paper Award.", "quote": "received the Best Paper Award"}],
             "summary": "A Best Paper Award."}
    tasks = []

    def model(task, user, max_tokens=None):               # the job names the task; the assembler builds the prompt
        tasks.append(task)
        if task == "read":
            return json.dumps(RECORD) if "Comparison of IoT" in user else "{}"
        if task == "classify":
            return json.dumps(award)
        return json.dumps({"authorship": "Keshav Kaushik is the second of three authors of this article in Processes.",
                           "scholarly_work": "The study compares protocols and reports how they behave under attack."})
    assert harness_job.run(BUCKET, KEY, student=model, openalex=lambda d: False) == "harness-document"
    assert set(tasks) == {"read", "classify", "write"}
    assert index(fake)[0]["sections"] == {"awards": 1, "scholarly_articles": 1}


def test_context_v2_reads_a_copy_once_and_skips_scrambled_files(monkeypatch):
    fake = FakeS3()
    monkeypatch.setattr(harness_job, "s3", fake)
    monkeypatch.setattr(harness_job, "CONTEXT", "v2")
    setup(fake, papers=2)                                       # paper0 and paper1 hold the same text: a copy
    scrambled = "i u r d n s b p o e s s e i e l n l y i i r t c t f n t o f i u y e o n s n r p m g " * 6
    base = f"derived/users/{OWNER}/Papers/files/{FOLDER}/upload-9"
    fake.objects[f"{base}/chunks.jsonl"] = json.dumps({"doc_id": "upload-9", "file_name": "scan.pdf", "text": scrambled}) + "\n"
    PAPER2 = PAPER.replace("We compare protocols.", "We compare protocols again.")
    fake.objects[f"derived/users/{OWNER}/Papers/files/{FOLDER}/upload-1/chunks.jsonl"] = "\n".join(
        json.dumps({"doc_id": "upload-1", "file_name": "paper1.pdf", "text": t, "chunk_index": i})
        for i, t in enumerate([PAPER, PAPER + " Part two."])) + "\n"
    fake.objects[f"derived/users/{OWNER}/Papers/files/{FOLDER}/upload-0/chunks.jsonl"] = "\n".join(
        json.dumps({"doc_id": "upload-0", "file_name": "paper0.pdf", "text": t, "chunk_index": i})
        for i, t in enumerate([PAPER, PAPER + " Part two.", PAPER2])) + "\n"
    seen = []

    def student(system, user):
        seen.append(user)
        return json.dumps(RECORD)

    assert harness_job.run(BUCKET, KEY, student=student, writer=writer, openalex=lambda d: False) == "harness-document"
    entry = index(fake)[0]
    assert len(seen) == 1                                       # only paper0 went to the model
    assert entry["extracted"]["skipped"] == 2 and entry["extracted"]["chunksDropped"] == {"scrambled": 1}


def test_harness_model_builds_prompts_with_the_assembler(monkeypatch):
    """Every call is assembled, recorded (no text) and byte-identical to the training format."""
    import article
    import prompt_assembler as pa
    sent = []

    class Client:
        class exceptions:
            class ModelNotReadyException(Exception):
                pass

        def invoke_model(self, modelId, body, accept, contentType):
            sent.append(json.loads(body))
            return {"body": io.BytesIO(json.dumps({"choices": [{"text": "{}"}]}).encode())}
    monkeypatch.setattr(harness_job.boto3, "client", lambda *a, **k: Client())
    ask = harness_job.harness_model("arn:test")
    msg = article.message("Paper text", "Keshav Kaushik")
    ask("read", msg)
    ask("classify", pa.harness_classify_message("Doc", "Keshav Kaushik"))
    assert sent[0]["prompt"] == harness_job.qwen3_prompt(article.STUDENT_PROMPT, msg)       # same as training
    assert sent[0]["max_tokens"] == 1500
    assert [e["task"] for e in ask.log] == ["read", "classify"] and all(e["trained"] for e in ask.log)
    assert "Paper text" not in json.dumps(ask.log)                                            # no text recorded
    parts, untrained = harness_job.prompt_summary(ask)
    assert parts == {"read": "harness_read#cde4b65d", "classify": "harness_classify#c0a01f57"} and untrained == []
