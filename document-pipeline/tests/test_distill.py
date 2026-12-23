import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distill"))
import article  # noqa: E402
import labels  # noqa: E402
import make_pairs  # noqa: E402

PAPER = ("Keshav Kaushik, Priya Rao. A lightweight intrusion detection model for IoT networks. "
         "IEEE Access, vol. 11, 2023. DOI: 10.1109/ACCESS.2023.0000000. This article has been cited 142 times.")
METHOD = ("We train the classifier with a learning rate of 0.001 for 40 epochs and report the mean of five runs "
          "on the held-out split. Table 3 lists the hyperparameters used for every baseline model in detail.")


def chunk(i, text, doc="d1"):
    return {"chunk_id": f"{doc}::{i:04d}", "doc_id": doc, "file_name": f"{doc}.pdf", "pages": [i + 1],
            "headings": ["Paper"], "text": text}


GOOD = {"criterion": "scholarly_articles", "beneficiary_named": True, "facts": [
    {"type": "venue", "value": "IEEE Access", "quote": "IEEE Access, vol. 11, 2023"},
    {"type": "citations", "value": "142 citations", "quote": "cited 142 times"}]}


def test_check_accepts_good_label():
    label, reason = labels.check(GOOD, chunk(0, PAPER))
    assert reason is None and label["criterion"] == "scholarly_articles"


def test_check_rejects_invented_quote_and_bad_criterion():
    bad = json.loads(json.dumps(GOOD))
    bad["facts"][0]["quote"] = "Nature, 2024"
    assert labels.check(bad, chunk(0, PAPER))[1] == "quote_not_in_chunk"
    assert labels.check({**GOOD, "criterion": "fame"}, chunk(0, PAPER))[1].startswith("bad_criterion")
    assert labels.check({"criterion": "awards", "facts": [], "beneficiary_named": False}, chunk(0, PAPER))[1] \
        == "criterion_without_facts"
    assert labels.check(None, chunk(0, PAPER))[1] == "not_json"


def test_quote_match_ignores_whitespace_case_and_curly_quotes():
    c = chunk(0, "The  jury\nselected  “Keshav Kaushik’s” work.")
    lab = {"criterion": "awards", "beneficiary_named": True,
           "facts": [{"type": "person", "value": "Keshav Kaushik", "quote": "the jury selected \"keshav kaushik's\" work"}]}
    assert labels.check(lab, c)[1] is None


def test_parse_handles_fences_and_prose():
    assert labels.parse('```json\n{"a": 1}\n```') == {"a": 1}
    assert labels.parse('Here you go: {"a": 1} thanks') == {"a": 1}
    assert labels.parse("no json") is None


def fake_teacher(message):
    if "cited 142 times" in message:
        return json.dumps(GOOD), {"inputTokens": 500, "outputTokens": 80}
    if "learning rate" in message:
        return '{"criterion": "none", "facts": [], "beneficiary_named": false}', {"inputTokens": 400, "outputTokens": 20}
    return "sorry", {"inputTokens": 300, "outputTokens": 5}


def test_label_writes_pairs_rejects_and_resumes(tmp_path, monkeypatch):
    chunks = [chunk(0, PAPER), chunk(1, METHOD), chunk(2, "x" * 250), chunk(3, "short text")]
    f = tmp_path / "chunks.jsonl"
    f.write_text("\n".join(json.dumps(c) for c in chunks))
    out = tmp_path / "out"
    argv = ["label", "--chunks", str(f), "--out", str(out), "--beneficiary", "Keshav Kaushik", "--teacher", "fake",
            "--min-chars", "100"]
    monkeypatch.setattr(make_pairs, "bedrock_teacher", lambda *a: fake_teacher)
    s = make_pairs.main(argv)
    assert s["kept"] == 2 and s["rejected"] == 1          # "short" is skipped (< 200 chars)
    assert s["rejection_reasons"] == {"not_json": 1}
    assert s["criteria"] == {"scholarly_articles": 1, "none": 1}
    assert s["input_tokens"] == 1200 and s["est_cost_usd"] > 0
    pair = json.loads((out / "pairs.jsonl").read_text().splitlines()[0])
    roles = [m["role"] for m in pair["messages"]]
    assert roles == ["system", "user", "assistant"]
    assert "Beneficiary: Keshav Kaushik" in pair["messages"][1]["content"]
    # second run: nothing left to do
    s2 = make_pairs.main(argv)
    assert s2["units_labelled"] == 3
    # retry: the rejected one is labelled again, kept pairs are not
    s3 = make_pairs.main(argv + ["--retry-rejected"])
    assert s3["kept"] == 2 and s3["rejected"] == 1 and (out / "rejected.previous.jsonl").exists()


def test_split_by_document_and_cap_none(tmp_path, monkeypatch):
    chunks = []
    for d in range(10):
        chunks.append(chunk(0, PAPER, f"doc{d}"))
        chunks += [chunk(i, METHOD + f" run {i}", f"doc{d}") for i in range(1, 5)]
    f = tmp_path / "chunks.jsonl"
    f.write_text("\n".join(json.dumps(c) for c in chunks))
    out = tmp_path / "out"
    monkeypatch.setattr(make_pairs, "bedrock_teacher", lambda *a: fake_teacher)
    make_pairs.main(["label", "--chunks", str(f), "--out", str(out), "--teacher", "fake", "--min-chars", "100"])
    make_pairs.main(["split", "--out", str(out)])
    data = out / "data"
    sets = {n: [json.loads(x) for x in (data / f"{n}.jsonl").read_text().splitlines()] for n in ("train", "valid", "test")}
    meta = json.loads((data / "split.json").read_text())
    assert meta["valid"]["documents"] == 1 and meta["test"]["documents"] == 1
    train_crit = [json.loads(x["messages"][-1]["content"])["criterion"] for x in sets["train"]]
    assert train_crit.count("none") / len(train_crit) <= 0.3 + 1e-9
    assert set(sets["train"][0]) == {"messages"}
    make_pairs.main(["review", "--out", str(out)])
    assert (out / "review.csv").exists()


# ---------------------------------------------------------------- article task

HEAD = ("Enhancing agricultural wireless sensor network security through integrated machine learning approaches\n"
        "Ishu Sharma, Aditya Bhardwaj, Keshav Kaushik (corresponding author) ORCID 0000-0003-3777-765X\n"
        "Security and Privacy, 7(6), e437. First published: 02 July 2024. https://doi.org/10.1002/spy2.437\n"
        "Abstract: We compare a decision tree, Gaussian naive Bayes and a random forest on labelled attack data. "
        "The random forest gave the best results.")
BODY = "Section 3 describes the dataset and the preprocessing steps applied before training. " * 4
STATEMENT = "Author contributions: I.S. and K.K. conceptualization and writing original draft. Data availability: public dataset."
RECORD = {
    "publication_type": "journal_article",
    "title": "Enhancing agricultural wireless sensor network security through integrated machine learning approaches",
    "authors": ["Ishu Sharma", "Aditya Bhardwaj", "Keshav Kaushik"], "beneficiary_position": 3,
    "corresponding_author": True, "orcid": "0000-0003-3777-765X", "affiliation": None,
    "venue": "Security and Privacy", "volume": "7", "issue": "6", "article_number_or_pages": "e437",
    "issue_year": 2024, "first_online": "02 July 2024", "doi": "10.1002/spy2.437",
    "contribution_roles": ["conceptualization", "writing original draft"],
    "research_question": "Which classifier best detects attacks on agricultural sensor networks?",
    "method": "Comparison of three classifiers on labelled attack data.",
    "results": ["The random forest gave the best results."], "data_statement": "Public dataset.",
    "retracted": False, "quotes": [{"field": "contribution_roles", "quote": "I.S. and K.K. conceptualization"}],
}


def paper_chunks(doc="p1"):
    return [chunk(0, HEAD, doc), *[chunk(i, BODY, doc) for i in range(1, 6)], chunk(6, STATEMENT * 3, doc)]


def test_paper_text_keeps_front_and_statements():
    text = article.paper_text(paper_chunks())
    assert HEAD in text and "Author contributions" in text
    assert text.count("Section 3") == 2 * 4   # chunks 1 and 2 only, not 3-5


def test_statements_survive_a_long_front_matter():
    long_front = [chunk(i, "Introduction text. " * 300, "p9") for i in range(3)]     # ~17,000 chars
    chs = long_front + [chunk(3, BODY, "p9"), chunk(4, "Conclusions here. " + STATEMENT, "p9")]
    text = article.paper_text(chs)
    assert "K.K. conceptualization" in text and len(text) <= 10100


def test_title_split_across_lines_still_matches():
    text = article.paper_text(paper_chunks()).replace("integrated machine", "inte-\ngrated machine")
    assert article.check(RECORD, text, "Keshav Kaushik")[1] is None


def test_article_check_accepts_and_rejects():
    text = article.paper_text(paper_chunks())
    assert article.check(RECORD, text, "Keshav Kaushik")[1] is None
    bad = lambda **kw: article.check({**RECORD, **kw}, text, "Keshav Kaushik")[1]  # noqa: E731
    # a DOI / ORCID not visible in the text becomes null (the model must not invent one)
    assert article.check({**RECORD, "doi": "10.1002/spy2.999"}, text, "Keshav Kaushik")[0]["doi"] is None
    assert article.check({**RECORD, "orcid": "0000-0001-2345-6789"}, text, "Keshav Kaushik")[0]["orcid"] is None
    assert bad(beneficiary_position=1) == "position_not_beneficiary"
    assert bad(title="A different title") == "title_not_in_text"
    assert bad(retracted=True) == "retraction_not_in_text"
    assert bad(quotes=[{"field": "doi", "quote": "sole author"}]) == "quote_not_in_text:doi"
    rec, reason = article.check({**RECORD, "quotes": RECORD["quotes"] + [{"field": "results", "quote": "made up"}]},
                                text, "Keshav Kaushik")
    assert reason is None and len(rec["quotes"]) == 1          # descriptive quote dropped, record kept
    assert bad(quotes=[]) == "roles_without_quote"
    assert article.check({k: v for k, v in RECORD.items() if k != "doi"}, text)[1] == "missing:doi"


def test_label_article_task(tmp_path, monkeypatch):
    chunks = paper_chunks("p1") + paper_chunks("p2")
    f = tmp_path / "chunks.jsonl"
    f.write_text("\n".join(json.dumps(c) for c in chunks))
    calls = []

    def teacher(message):
        calls.append(message)
        return json.dumps(RECORD), {"inputTokens": 3000, "outputTokens": 400}
    monkeypatch.setattr(make_pairs, "bedrock_teacher", lambda *a: teacher)
    s = make_pairs.main(["label", "--task", "article", "--chunks", str(f), "--out", str(tmp_path / "out"),
                         "--beneficiary", "Keshav Kaushik", "--teacher", "fake", "--min-chars", "100"])
    assert len(calls) == 2 and s["kept"] == 2 and s["publication_types"] == {"journal_article": 2}
    pair = json.loads((tmp_path / "out" / "pairs.jsonl").read_text().splitlines()[0])
    assert json.loads(pair["messages"][-1]["content"])["doi"] == "10.1002/spy2.437"


def test_reference_list_is_not_shown_and_openalex_conflicts_rejected():
    refs = chunk(3, "References 1. Someone. PLoS Computational Biology 9(10) e1003285. doi 10.1371/journal.pcbi.1003285", "p1")
    refs["headings"] = ["References"]
    chs = paper_chunks()[:3] + [refs] + paper_chunks()[3:]
    text = article.paper_text(chs)
    assert "pcbi" not in text
    known = {article._loose(RECORD["title"]): {"doi": "10.1002/spy2.437", "year": "2024"}}
    assert article.check(RECORD, text, "Keshav Kaushik", known)[1] is None
    other = {article._loose(RECORD["title"]): {"doi": "10.9999/other", "year": "2024"}}
    assert article.check(RECORD, text, "Keshav Kaushik", other)[1] == "doi_conflicts_openalex"
    old = {article._loose(RECORD["title"]): {"doi": "", "year": "2030"}}
    assert article.check(RECORD, text, "Keshav Kaushik", old)[1] == "year_conflicts_openalex"


def test_furniture_text_takes_headers_of_first_pages():
    d = {"texts": [
        {"label": "page_header", "text": "Scientific  Reports | (2026) 16:1234", "prov": [{"page_no": 1}]},
        {"label": "page_footer", "text": "https://doi.org/10.1038/s41598-026-01234-5", "prov": [{"page_no": 1}]},
        {"label": "page_header", "text": "Scientific Reports | (2026) 16:1234", "prov": [{"page_no": 2}]},
        {"label": "page_header", "text": "Page 9 header", "prov": [{"page_no": 9}]},
        {"label": "text", "text": "Body text", "prov": [{"page_no": 1}]}]}
    f = article.furniture_text(d)
    assert f.splitlines() == ["Scientific Reports | (2026) 16:1234", "https://doi.org/10.1038/s41598-026-01234-5"]
    text = article.paper_text(paper_chunks(), furniture=f)
    assert "Scientific Reports | (2026)" in text


def test_teacher_retries_without_temperature(monkeypatch):
    import types
    calls = []

    class VE(Exception):
        pass

    class Client:
        exceptions = types.SimpleNamespace(ValidationException=VE)

        def converse(self, **kw):
            calls.append(kw["inferenceConfig"])
            if "temperature" in kw["inferenceConfig"]:
                raise VE("This model doesn't support the temperature field.")
            return {"output": {"message": {"content": [{"reasoningContent": {}}, {"text": "{}"}]}}, "usage": {}}

    import boto3
    monkeypatch.setattr(boto3, "client", lambda *a, **k: Client())
    ask = make_pairs.bedrock_teacher("us.amazon.ergo-1.0", "us-east-2", 100)
    assert ask("x")[0] == "{}" and ask("y")[0] == "{}"
    assert calls == [{"maxTokens": 100, "temperature": 0.0}, {"maxTokens": 100}, {"maxTokens": 100}]


def test_year_check_accepts_first_online_year():
    text = article.paper_text(paper_chunks())
    known = {article._loose(RECORD["title"]): {"doi": "", "year": "2021"}}
    rec = {**RECORD, "issue_year": 2024, "first_online": "14 July 2021"}
    assert article.check(rec, text, "Keshav Kaushik", known)[1] is None
    rec = {**RECORD, "issue_year": 2024, "first_online": None}     # issue 3 years after first online: fine
    assert article.check(rec, text, "Keshav Kaushik", known)[1] is None
    rec = {**RECORD, "issue_year": 2018, "first_online": None}     # before OpenAlex's first year: wrong
    assert article.check(rec, text, "Keshav Kaushik", known)[1] == "year_conflicts_openalex"


def test_statement_under_references_heading_is_kept_but_reference_list_is_not():
    st = chunk(5, "Author Contributions: Conceptualization, A.B., K.K. and S.B.; methodology, K.K.\n"
                  "Data Availability Statement: Not applicable.\n"
                  "References\n1. Someone. PLoS Computational Biology 9(10). doi 10.1371/journal.pcbi.1003285", "p1")
    st["headings"] = ["References"]
    text = article.paper_text(paper_chunks()[:5] + [st])
    assert "K.K. and S.B.; methodology" in text and "Data Availability" in text
    assert "pcbi" not in text


def test_s3_read_retries_a_dropped_connection(monkeypatch):
    import io
    calls = []

    class S3:
        def get_object(self, Bucket, Key):
            calls.append(Key)
            if len(calls) < 3:
                raise ConnectionResetError(54, "Connection reset by peer")
            return {"Body": io.BytesIO(b"ok")}
    monkeypatch.setattr(make_pairs.time, "sleep", lambda s: None)
    assert make_pairs.s3_read(S3(), "b", "derived/users/u/c/files/f/upload-1/chunks.jsonl") == "ok" and len(calls) == 3
