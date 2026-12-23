"""rag-ask tests: request validation, per-user scope on every search, and response shape (offline)."""
import json
import os
import sys

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import pytest  # noqa: E402

import ask_api  # noqa: E402
import rag_answer  # noqa: E402
import rag_store  # noqa: E402
from test_rag import FakeOpenSearch, fake_vector  # noqa: E402

ALICE = "a" * 64
BOB = "b" * 64
FILE = "c" * 64


@pytest.fixture
def searched(monkeypatch):
    """Captures every search call and fakes the LLM."""
    calls = []
    hits = [{"score": 0.81, "chunk_id": f"{FILE}::0000", "doc_id": FILE, "file_id": FILE, "user_id": ALICE,
             "case": "Awards", "file_name": "IEEE award letter.pdf", "pages": [1], "headings": ["Award"],
             "source_key": f"users/{ALICE}/Awards/files/x/upload-{FILE}-IEEE-award-letter.pdf",
             "text": "Alice received the IEEE Early Career Award in 2024."},
            {"score": 0.62, "chunk_id": f"{FILE}::0001", "doc_id": FILE, "file_id": FILE, "user_id": ALICE,
             "case": "Awards", "file_name": "IEEE award letter.pdf", "pages": [2], "headings": [],
             "text": "Signed, the committee."}]

    def fake_search(question, **kw):
        calls.append(kw)
        return list(hits)
    monkeypatch.setattr(rag_store, "search", fake_search)
    monkeypatch.setattr(rag_answer, "call_llm",
                        lambda prompt, system=None, model_id=None: ("Alice won the IEEE Early Career Award in 2024 [1].",
                                                                    {"inputTokens": 90, "outputTokens": 14}))
    return calls


def test_applicant_search_is_limited_to_own_user_id(searched):
    out = ask_api.handler({"question": "Which awards?", "scope": {"user_ids": [ALICE]},
                           "actor": {"id": ALICE, "role": "applicant"}}, None)
    assert out["ok"] and out["found"]
    assert searched[-1]["user_ids"] == [ALICE] and searched[-1]["index"] == "evidence-chunks"
    first = out["citations"][0]
    assert first["n"] == 1 and first["cited"] and first["file_name"] == "IEEE award letter.pdf"
    assert first["file_id"] == FILE and first["case"] == "Awards" and first["pages"] == [1]
    assert out["citations"][1]["cited"] is False


def test_attorney_scope_and_case_filter(searched):
    ask_api.handler({"question": "q", "scope": {"user_ids": [BOB, ALICE, ALICE]}, "case": "Awards", "k": 3,
                     "actor": {"id": BOB, "role": "attorney"}}, None)
    assert searched[-1]["user_ids"] == [ALICE, BOB] and searched[-1]["case"] == "Awards" and searched[-1]["k"] == 3


def test_admin_can_search_everyone_but_others_cannot(searched):
    assert ask_api.handler({"question": "q", "scope": {"all": True}, "actor": {"role": "admin"}}, None)["ok"]
    assert searched[-1]["user_ids"] is None
    out = ask_api.handler({"question": "q", "scope": {"all": True}, "actor": {"role": "applicant"}}, None)
    assert out == {"ok": False, "error": "bad_request", "message": "Only administrators can search every user."}


@pytest.mark.parametrize("actor", [None, {}, {"role": "superuser"}, {"id": ALICE}])
def test_all_users_scope_needs_an_admin_or_owner_role(searched, actor):
    event = {"question": "q", "scope": {"all": True}}
    if actor is not None:
        event["actor"] = actor
    out = ask_api.handler(event, None)
    assert out == {"ok": False, "error": "bad_request", "message": "Only administrators can search every user."}
    assert ask_api.handler({"question": "q", "scope": {"all": True}, "actor": {"role": "owner"}}, None)["ok"]


@pytest.mark.parametrize("event", [
    {"question": "", "scope": {"user_ids": [ALICE]}},
    {"question": "q"},                                            # no scope = no access
    {"question": "q", "scope": {}},
    {"question": "q", "scope": {"user_ids": ALICE}},              # not a list
    {"question": "q", "scope": {"user_ids": ["alice@example.com"]}},
    {"question": "q", "scope": {"user_ids": [ALICE]}, "case": "../other"},
    {"question": "q", "scope": {"user_ids": [ALICE]}, "k": 99},
    {"question": "q" * 5000, "scope": {"user_ids": [ALICE]}},
])
def test_bad_requests_never_search(searched, event):
    out = ask_api.handler(event, None)
    assert out["ok"] is False and out["error"] == "bad_request"
    assert searched == []


def test_empty_scope_finds_nothing_without_calling_llm(monkeypatch):
    monkeypatch.setattr(rag_store, "embed", fake_vector)
    monkeypatch.setattr(rag_answer, "call_llm", lambda *a, **k: pytest.fail("LLM must not be called"))
    out = ask_api.handler({"question": "q", "scope": {"user_ids": []}}, None)
    assert out["ok"] and out["found"] is False and out["citations"] == []


def test_real_search_filter_carries_user_scope(monkeypatch):
    monkeypatch.setattr(rag_store, "embed", fake_vector)
    os_client = FakeOpenSearch()
    monkeypatch.setattr(rag_store, "client", lambda: os_client)
    monkeypatch.setattr(rag_answer, "call_llm", lambda *a, **k: ("x", {}))
    ask_api.handler({"question": "q", "scope": {"user_ids": [ALICE]}, "file_id": FILE}, None)
    flt = os_client.searches[-1]["query"]["knn"][rag_store.VECTOR_FIELD]["filter"]["bool"]["filter"]
    assert {"terms": {"user_id": [ALICE]}} in flt and {"term": {"doc_id": FILE}} in flt


def test_low_scores_are_dropped_by_the_not_found_guard(searched, monkeypatch):
    monkeypatch.setattr(ask_api.settings, "ASK_MIN_SCORE", 0.9)
    out = ask_api.handler({"question": "q", "scope": {"user_ids": [ALICE]}}, None)
    assert out["ok"] and out["found"] is False and "couldn't find" in out["answer"]


def test_function_url_body_and_internal_errors(monkeypatch, searched):
    out = ask_api.handler({"body": json.dumps({"question": "q", "scope": {"user_ids": [ALICE]}})}, None)
    assert out["ok"]
    monkeypatch.setattr(rag_store, "search", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("aoss down")))
    out = ask_api.handler({"question": "q", "scope": {"user_ids": [ALICE]}}, None)
    assert out == {"ok": False, "error": "internal", "message": "The evidence search is temporarily unavailable."}
