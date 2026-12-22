"""Scenario router, context manager, prompt assembler and the rag-ask v2 path (offline)."""
import os
import sys

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import pytest  # noqa: E402

import ask_api  # noqa: E402
import context_manager as cm  # noqa: E402
import prompt_assembler as pa  # noqa: E402
import rag_answer  # noqa: E402
import scenario_router as sr  # noqa: E402
import settings  # noqa: E402

ALICE = "a" * 64
SCRAMBLED = "i u r d n s b p o e s s e i e l n l y i i r t c t f n t o f i u y e o n s n r p m g . o m c r f a t R o a"
REVIEW = ("Dear Dr. Rao, thank you for your review of manuscript JMS-2023-0412 for the Journal of Membrane "
          "Science. Your comments were sent to the authors on 14 March 2023.")
REVIEW_COPY = REVIEW + " "   # same passage, other upload
AWARD = "Dr. Rao received the Aster Prize for Applied Robotics in 2023, selected from 412 nominees."


def hit(cid, text, score, file_name="doc.pdf"):
    return {"chunk_id": cid, "text": text, "score": score, "file_name": file_name, "pages": [1], "headings": []}


# ---------- scenario library and router ----------

def test_library_loads_every_scenario_with_a_general_fallback():
    lib = sr.library()
    assert "general" in lib and len(lib) >= 10
    for s in lib.values():
        assert s.criteria and all(c in sr.CRITERIA for c in s.criteria)
        assert set(s.search_queries) <= set(s.criteria)


@pytest.mark.parametrize("question,expected", [
    ("Which journals has the researcher reviewed for?", "researcher-articles-judging"),
    ("What did the press write about the startup founder?", "founder-leading-role-press"),
    ("What is her salary as VP compared with others?", "executive-high-salary"),
    ("Which galleries showed the artist's paintings?", "artist-exhibitions-awards"),
    ("Summarise the documents", "general"),
    ("What topics does the AI Engineering book cover?", "general"),     # "engineering" is not "engineer"
])
def test_router_picks_scenario_from_profile_words(question, expected):
    assert sr.pick(question)[0].id == expected


def test_router_respects_explicit_scenario_and_falls_back_on_unknown():
    assert sr.pick("anything", scenario_id="physician-clinical-research")[0].id == "physician-clinical-research"
    s, why = sr.pick("anything", scenario_id="no-such-scenario")
    assert s.id == "general" and "unknown" in why


def test_router_uses_claimed_criteria():
    s, _ = sr.pick("Tell me about the evidence", case_criteria=["vii", "i", "iii", "x"])
    assert s.id in ("artist-exhibitions-awards", "performer-commercial-success")


def test_criteria_detection():
    assert sr.criteria_in("Which awards and prizes did she win?") == ["i"]
    assert sr.criteria_in("Which journals did he review papers for?") == ["iv", "vi"]
    assert sr.criteria_in("Hello") == []


# ---------- context manager ----------

def test_quality_filter_drops_scrambled_and_short_text():
    assert cm.quality(SCRAMBLED) == (False, "scrambled")
    assert cm.quality("Page 4") == (False, "too_short")
    assert cm.quality("12 34 56 78 90 11 22 33 44 55 66 77 88 99 00 12 34 56") == (False, "not_text")
    assert cm.quality(REVIEW) == (True, "")


def test_gather_filters_dedupes_and_searches_per_criterion():
    calls = []

    def fake_search(q, **kw):
        calls.append((q, kw))
        return [hit("a::1", REVIEW, 0.81, "review-a.pdf"), hit("b::1", REVIEW_COPY, 0.80, "review-b.pdf"),
                hit("c::4", SCRAMBLED, 0.79, "battery.pdf"), hit("d::2", AWARD, 0.40, "prize.pdf")]

    s = sr.library()["researcher-articles-judging"]
    ctx = cm.gather("Which journals did she review for?", s, ["iv", "vi"], k=6, user_ids=[ALICE],
                    case="Judging", min_score=0.5, search=fake_search)
    assert [h["chunk_id"] for h in ctx.hits] == ["a::1"]
    assert ctx.dropped == {"duplicate": 1, "scrambled": 1, "low_score": 1}
    assert ctx.searches == 3                                   # question + iv + vi
    assert all(kw["user_ids"] == [ALICE] and kw["case"] == "Judging" for _, kw in calls)   # scope on every search


def test_gather_keeps_best_score_across_searches_and_respects_k_and_budget():
    texts = [f"Evidence passage number {i} about the applicant's peer review work for journals." * 3 for i in range(8)]

    def fake_search(q, **kw):
        return [hit(f"x::{i}", t, 0.9 - i * 0.01) for i, t in enumerate(texts)]

    s = sr.library()["general"]
    assert len(cm.gather("q", s, [], k=3, user_ids=None, search=fake_search).hits) == 3
    small = cm.gather("q", s, [], k=8, user_ids=None, budget_tokens=150, search=fake_search)
    assert 1 <= len(small.hits) < 8 and small.evidence_tokens <= 150 and small.dropped.get("over_budget")


# ---------- prompt assembler ----------

def test_assembler_is_deterministic_and_records_parts():
    s = sr.library()["researcher-articles-judging"]
    hits = [hit("a::1", REVIEW, 0.8, "review.pdf")]
    p1 = pa.assemble_answer("Which journals?", s, hits, ["iv"])
    p2 = pa.assemble_answer("Which journals?", s, hits, ["iv"])
    assert p1.hash == p2.hash and p1.system == p2.system and p1.user == p2.user
    assert p1.ref == "rules@1 + researcher-articles-judging@1 + criteria@1 + task_answer@1"
    assert "[1] Document: review.pdf" in p1.user and p1.user.rstrip().endswith("Answer with citations:")
    assert "iv: Judging" in p1.system and "vi:" not in p1.system
    assert pa.assemble_answer("Other question?", s, hits, ["iv"]).hash != p1.hash


def test_rules_part_matches_v1_prompt():
    assert pa.part("rules")[0] == ask_api.EVIDENCE_PROMPT       # v2 keeps the same rules as v1


def test_qwen3_chat_format():
    assert pa.qwen3_chat("S", "U").endswith("<|im_start|>assistant\n<think>\n\n</think>\n\n")


# ---------- rag-ask v2 path ----------

@pytest.fixture
def v2(monkeypatch):
    monkeypatch.setattr(settings, "ASK_CONTEXT", "v2")
    prompts = []
    monkeypatch.setattr(cm.rag_store, "search", lambda q, **kw: [
        hit("a::1", REVIEW, 0.81, "review-a.pdf"), hit("b::1", REVIEW_COPY, 0.8, "review-b.pdf"),
        hit("c::4", SCRAMBLED, 0.79, "battery.pdf")])

    def fake_llm(prompt, system=None, model_id=None):
        prompts.append((system, prompt))
        return "She reviewed for the Journal of Membrane Science [1].", {"inputTokens": 120}
    monkeypatch.setattr(rag_answer, "call_llm", fake_llm)
    return prompts


def test_v2_answer_uses_clean_context_and_reports_it(v2):
    out = ask_api.handler({"question": "Which journals has the researcher reviewed for?",
                           "scope": {"user_ids": [ALICE]}, "actor": {"id": ALICE, "role": "applicant"}}, None)
    assert out["ok"] and out["found"] and len(out["citations"]) == 1 and out["citations"][0]["cited"]
    c = out["context"]
    assert c["scenario"] == "researcher-articles-judging@1" and c["dropped"] == {"duplicate": 1, "scrambled": 1}
    assert c["prompt_hash"] and "rules@1" in c["parts"]
    system, user = v2[-1]
    assert "Applicant type:" in system and "battery.pdf" not in user


def test_v2_with_reranker_switched_on(v2, monkeypatch):
    made = []

    def fake_bedrock_reranker(model, region):
        made.append((model, region))

        def score(q, texts):
            return [0.9] * len(texts)
        score.name = model
        return score
    monkeypatch.setattr(cm, "bedrock_reranker", fake_bedrock_reranker)
    monkeypatch.setattr(settings, "RERANK_MODEL", "amazon.rerank-v1:0")
    monkeypatch.setattr(settings, "ASK_TAU", 0.5)
    monkeypatch.setattr(ask_api, "_RERANKER", [])
    cm._rerank_down_until = 0.0
    out = ask_api.handler({"question": "Which journals has the researcher reviewed for?",
                           "scope": {"user_ids": [ALICE]}, "actor": {"id": ALICE, "role": "applicant"}}, None)
    c = out["context"]
    assert made == [("amazon.rerank-v1:0", "us-west-2")] and c["reranker"] == "amazon.rerank-v1:0"
    assert c["pipeline"] == "linear-1" and c["alpha"] == 0.8 and c["tau"] == 0.5
    assert out["citations"][0]["score"] == round(0.8 * 0.9 + 0.2 * 0.81, 4)          # final, not cosine


def test_v2_validates_scenario_and_criteria(v2):
    bad = ask_api.handler({"question": "q", "scope": {"user_ids": [ALICE]}, "case_criteria": ["xi"]}, None)
    assert bad["error"] == "bad_request"
    ok = ask_api.handler({"question": "q", "scope": {"user_ids": [ALICE]}, "scenario": "general",
                          "case_criteria": ["iv"]}, None)
    assert ok["ok"] and ok["context"]["scenario"] == "general@1"


def test_v1_stays_the_default(monkeypatch):
    assert settings.ASK_CONTEXT == "v1"


def test_sample_scenarios_all_pass():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "eval"))
    import run_scenarios
    assert run_scenarios.offline(os.path.join(os.path.dirname(__file__), "..", "eval", "scenarios",
                                              "sample_cases.jsonl")) == 0


def test_whole_file_copies_are_used_once():
    a1 = "Chapter one explains prompt engineering, context construction and evaluation of model outputs in detail."
    a2 = "Chapter five covers agents, tool selection, planning, reflection and error correction for applications."
    a3 = "Chapter eight describes dataset engineering, data synthesis and data verification for finetuning."

    def fake_search(q, **kw):
        assert kw["k"] == 30                                    # N = CANDIDATES_PER_SEARCH
        return [dict(hit("A::1", a1, 0.9, "book.pdf"), file_id="A"), dict(hit("B::1", a1 + " ", 0.89, "book (1).pdf"), file_id="B"),
                dict(hit("A::2", a2, 0.8, "book.pdf"), file_id="A"), dict(hit("B::2", a2, 0.79, "book (1).pdf"), file_id="B"),
                dict(hit("B::3", a3, 0.78, "book (1).pdf"), file_id="B")]
    ctx = cm.gather("q", sr.library()["general"], [], k=6, user_ids=None, search=fake_search)
    assert [h["chunk_id"] for h in ctx.hits] == ["A::1", "A::2"]
    assert ctx.dropped == {"duplicate_file": 3}


def test_one_shared_quote_does_not_make_files_copies():
    q = "The committee selected 3 of 412 nominees for the Aster Prize for Applied Robotics in 2023."
    other = "A separate letter from the department head describing the applicant's leading role in the lab."

    def fake_search(qq, **kw):
        return [dict(hit("A::1", q, 0.9, "award.pdf"), file_id="A"), dict(hit("B::1", q, 0.85, "letter.pdf"), file_id="B"),
                dict(hit("B::2", other, 0.8, "letter.pdf"), file_id="B")]
    ctx = cm.gather("q", sr.library()["general"], [], k=6, user_ids=None, search=fake_search)
    assert [h["chunk_id"] for h in ctx.hits] == ["A::1", "B::2"] and ctx.dropped == {"duplicate": 1}


# ---------- Harness job: folder clean-up ----------

def _chunk(text, name):
    return {"text": text, "file_name": name}


BOOK = [f"Chapter {i}: building applications with foundation models, evaluation, prompts and agents part {i}."
        for i in range(6)]


def test_clean_folder_drops_scrambled_text_and_reads_copies_once():
    papers = {
        "book": [_chunk(t, "AI Engineering.pdf") for t in BOOK],
        "book_copy": [_chunk(t + " ", "AI Engineering (1).pdf") for t in BOOK[:5]],
        "battery": [_chunk(SCRAMBLED, "battery.pdf"), _chunk(AWARD, "battery.pdf")],
        "broken": [_chunk(SCRAMBLED, "scan.pdf")],
        "letter": [_chunk(BOOK[0], "letter.pdf"), _chunk(REVIEW, "letter.pdf"), _chunk(AWARD + " more", "letter.pdf")],
    }
    clean, skipped, drops = cm.clean_folder(papers)
    assert set(clean) == {"book", "battery", "letter"}                 # a letter quoting one passage is no copy
    twice = {"a": [_chunk(t, "Agents.pdf") for t in BOOK], "b": [_chunk(t, "Agents.pdf") for t in BOOK]}
    assert cm.clean_folder(twice)[1] == {"b": "same file uploaded twice"}
    assert skipped == {"book_copy": "copy of AI Engineering.pdf",
                       "broken": "text could not be read (scanned or damaged PDF)"}
    assert drops == {"scrambled": 2} and len(clean["battery"]) == 1
    assert list(clean) == ["book", "battery", "letter"]                # folder order kept


def test_harness_job_v2_lists_skipped_documents(monkeypatch):
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "distill"))
    import harness_job
    import evidence_document as ed
    results = [harness_job.skipped_result("b", [_chunk("x", "AI Engineering (1).pdf")], "copy of AI Engineering.pdf")]
    _, _, _, not_used = ed.build(results, "")
    assert not_used == [({"title": "AI Engineering (1).pdf", "file_name": "AI Engineering (1).pdf"},
                         "copy of AI Engineering.pdf")]


# ---------- prompt assembler: Harness tasks match training ----------

def test_harness_prompts_match_what_v2_was_trained_on():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "distill"))
    for task in ("read", "classify", "write"):
        p = pa.harness_prompt(task, "user text")
        assert p.trained, f"{task}: prompt differs from training ({p.ref}); retrain or update TRAINED deliberately"


def test_harness_user_messages_match_the_live_and_training_code():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "distill"))
    import article
    import evidence_document as ed
    import harness_document as hd
    import make_v2_data
    assert pa.harness_read_message("T", "Ann Lee") == article.message("T", "Ann Lee")
    assert pa.harness_read_message("T", "") == article.message("T", "")
    seen = []
    ed.classify(lambda m: (seen.append(m) or "{}", {}), "Doc text", "Ann Lee")
    ed.classify(lambda m: (seen.append(m) or "{}", {}), "Doc text", "")
    assert seen == [pa.harness_classify_message("Doc text", "Ann Lee"), pa.harness_classify_message("Doc text", "")]
    rec = {"title": "T", "authors": ["Ann Lee"]}
    hd.write_one(lambda m: (seen.append(m) or "{}", {}), {"rec": rec}, "Ann Lee")
    assert seen[-1] == pa.harness_write_message(rec, "Ann Lee") == make_v2_data.writer_message("Ann Lee", rec)


def test_a_changed_harness_prompt_is_flagged(monkeypatch):
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "distill"))
    import evidence_document as ed
    monkeypatch.setattr(ed, "CLASSIFY_PROMPT", ed.CLASSIFY_PROMPT + " Be brief.")
    p = pa.harness_prompt("classify", "x")
    assert not p.trained and p.ref != "harness_classify#c0a01f57"


# ---------- linear pipeline: one test per stage formula ----------

def test_rrf_formula_and_merge_keeps_best_cosine():
    assert cm.rrf([1]) == 1 / 61 and abs(cm.rrf([1, 3]) - (1 / 61 + 1 / 63)) < 1e-12
    a = hit("a::1", REVIEW, 0.70, "a.pdf")
    b = hit("b::1", AWARD, 0.90, "b.pdf")
    merged = cm.merge_rrf([("question", [b, a]), ("iv", [dict(a, score=0.75)])])
    assert [c["chunk_id"] for c in merged] == ["a::1", "b::1"]       # found twice beats found once
    assert merged[0]["cos"] == 0.75 and merged[0]["ranks"] == [2, 1] and merged[0]["matched"] == ["question", "iv"]
    many = [("question", [hit(f"x::{i}", REVIEW + str(i), 0.5) for i in range(150)])]
    assert len(cm.merge_rrf(many)) == cm.MAX_RERANK == 100


def test_fuse_formula():
    c = [{"r": 0.9, "cos": 0.5}, {"r": 0.2, "cos": 0.95}]
    cm.fuse(c, alpha=0.8)
    assert abs(c[0]["final"] - (0.8 * 0.9 + 0.2 * 0.5)) < 1e-12 and c[0]["score"] == c[0]["final"]
    assert abs(c[1]["final"] - (0.8 * 0.2 + 0.2 * 0.95)) < 1e-12


def test_rerank_falls_back_to_cosine_when_off_or_failing():
    cm._rerank_down_until = 0.0
    cands = [{"text": "x", "cos": 0.7}]
    assert cm.rerank("q", cands, None) == "fallback: off" and cands[0]["r"] == 0.7

    def broken(q, texts):
        raise TimeoutError("slow")
    cands = [{"text": "x", "cos": 0.6}]
    assert cm.rerank("q", cands, broken) == "fallback: TimeoutError" and cands[0]["r"] == 0.6

    def working(q, texts):
        return [0.99] * len(texts)
    working.name = "amazon.rerank-v1:0"
    assert cm.rerank("q", cands, working) == "fallback: re-ranker unavailable"     # skipped for 10 minutes
    cm._rerank_down_until = 0.0
    assert cm.rerank("q", cands, working) == "amazon.rerank-v1:0" and cands[0]["r"] == 0.99


def test_reranker_reorders_and_tau_prunes_on_final_score():
    cm._rerank_down_until = 0.0
    weak_match_but_right = "The applicant reviewed 14 manuscripts for the journal Soft Robotics Letters in 2022."
    strong_match_but_off = "The applicant's salary as Vice President was USD 310,000 in 2024 according to payroll."

    def fake_search(q, **kw):
        return [hit("off::1", strong_match_but_off, 0.80, "pay.pdf"), hit("right::1", weak_match_but_right, 0.70, "rev.pdf")]

    def reranker(q, texts):
        return [0.95 if "manuscripts" in t else 0.05 for t in texts]
    reranker.name = "test"
    ctx = cm.gather("Which journals did she review for?", sr.library()["general"], [], k=6, user_ids=None,
                    search=fake_search, reranker=reranker, alpha=0.8, min_score=0.5)
    assert [h["chunk_id"] for h in ctx.hits] == ["right::1"]          # 0.8*0.95+0.2*0.70 = 0.90 kept
    assert ctx.dropped == {"low_score": 1}                            # 0.8*0.05+0.2*0.80 = 0.20 < tau
    assert ctx.reranker == "test" and [s for s, _ in ctx.stages] == ["retrieve", "merge", "rerank", "prune", "select"]


def test_select_never_cuts_and_skips_what_does_not_fit():
    ctx = cm.Context(hits=[])
    big, small = "word " * 400, "word " * 20                         # ~501+30 and ~26+30 tokens
    kept, used = cm.select(ctx, [{"text": big}, {"text": small}, {"text": small}], k=6, budget_tokens=200)
    assert len(kept) == 2 and used <= 200 and ctx.dropped == {"over_budget": 1}


def test_bedrock_reranker_request_shape(monkeypatch):
    sent = {}

    class FakeClient:
        def rerank(self, **kw):
            sent.update(kw)
            return {"results": [{"index": 1, "relevanceScore": 0.9}, {"index": 0, "relevanceScore": 0.1}]}
    import boto3

    def fake_client(service, region_name=None, **kw):
        sent["service"], sent["region"] = service, region_name
        return FakeClient()
    monkeypatch.setattr(boto3, "client", fake_client)
    score = cm.bedrock_reranker("amazon.rerank-v1:0", "us-west-2")
    assert score("q", ["a", "b"]) == [0.1, 0.9] and score.name == "amazon.rerank-v1:0"
    cfg = sent["rerankingConfiguration"]["bedrockRerankingConfiguration"]
    assert sent["service"] == "bedrock-agent-runtime" and sent["region"] == "us-west-2" and cfg["numberOfResults"] == 2
    assert cfg["modelConfiguration"]["modelArn"] == "arn:aws:bedrock:us-west-2::foundation-model/amazon.rerank-v1:0"
    assert sent["queries"] == [{"type": "TEXT", "textQuery": {"text": "q"}}]


def test_calibration_finds_full_recall_with_perfect_scores():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "eval"))
    import calibrate
    cases = calibrate.load_cases(os.path.join(os.path.dirname(__file__), "..", "eval", "scenarios", "sample_cases.jsonl"),
                                 None)
    for c in cases:
        for x in c["chunks"]:
            x["cos"], x["r"] = 0.6, (1.0 if x["label"] == "right" else 0.0)
    best = calibrate.choose(calibrate.grid(cases, [0.8]), 0.95)
    assert best["recall"] == 1.0 and best["junk"] == 0 and best["noise"] == 0 and best["tau"] >= 0.25
