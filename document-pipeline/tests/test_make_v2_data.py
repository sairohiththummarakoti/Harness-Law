"""Harness model v2 training data (distill/make_v2_data.py), offline with fake teacher/generator."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distill"))
import make_v2_data as v2  # noqa: E402

REC = {"publication_type": "journal_article", "title": "Comparison of IoT Protocols", "authors": ["A B", "Keshav Kaushik"],
       "beneficiary_position": 2, "corresponding_author": None, "venue": "Processes", "volume": "10", "issue": None,
       "article_number_or_pages": "1952", "issue_year": 2022, "doi": "10.3390/pr10101952", "contribution_roles": [],
       "research_question": "How do protocols compare?", "method": "Simulation.", "results": ["97.7% accuracy"],
       "quotes": [{"field": "title", "quote": "Comparison of IoT Protocols"}], "retracted": False}
PAPER = "Comparison of IoT Protocols\nA B, Keshav Kaushik\nProcesses 2022, 10, 1952. We compare protocols. " * 3


def data_dir(tmp_path):
    d = tmp_path / "data"
    d.mkdir()
    for split, n in (("train", 4), ("valid", 1), ("test", 1)):
        rows = [{"messages": [{"role": "system", "content": "s"}, {"role": "user", "content": f"Beneficiary: Keshav Kaushik\n\n{PAPER}"},
                              {"role": "assistant", "content": json.dumps(REC)}]} for _ in range(n)]
        (d / f"{split}.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
    return d


def args(d, **kw):
    import argparse
    return argparse.Namespace(data=str(d), teacher="t", generator="g", workers=2, limit=0, per_kind=2, papers=4, **kw)


def test_all_steps(tmp_path, monkeypatch):
    monkeypatch.setattr(v2, "OUT", tmp_path / "v2")
    d = data_dir(tmp_path)
    good = json.dumps({"authorship": "Keshav Kaushik is the second of two authors of this article, published in Processes, volume 10, article 1952 (2022), with the DOI shown in the record.",
                       "scholarly_work": "The study asks how IoT protocols compare, uses simulation to test them, and reports 97.7% accuracy for the best setup, as the record states for this paper and its method."})
    bad = json.dumps({"authorship": "Cited 412 times by peers around the world in many leading venues of the field, which shows the wide influence of this specific article.",
                      "scholarly_work": "A review that compares protocols by simulation and reports results in the record, with numbers exactly as given in the study."})
    answers = iter([good, bad] * 10)
    v2.cmd_write(args(d), ask=lambda m: (next(answers), {}))
    written = v2.read(tmp_path / "v2" / "write.jsonl")
    assert 0 < len(written) < 6                                   # the invented number was rejected
    assert written[0]["messages"][0]["content"].startswith("You draft one article page")

    def gen(prompt):
        return ("Certificate of Excellence. This certifies that Ananya Sharma received the Best Paper Award "
                "in 2023 from the Society of Imaginary Engineers. " * 4), {}
    v2.cmd_synth(args(d), gen=gen)
    synth = v2.read(tmp_path / "v2" / "synth.jsonl")
    assert len(synth) == 2 * (len(v2.KINDS) - 1) + 3

    def teacher(message):
        is_paper = "Comparison of IoT" in message
        crit = "scholarly_articles" if is_paper else "awards"
        quote = "Comparison of IoT Protocols" if is_paper else "received the Best Paper Award"
        return json.dumps({"criterion": crit, "document_type": "x", "title": None, "beneficiary_named": True,
                           "facts": [{"fact": "f", "quote": quote}], "summary": "s"}), {}
    v2.cmd_classify(args(d), ask=teacher)
    kept = v2.read(tmp_path / "v2" / "classify.jsonl")
    kinds = {json.loads(r["messages"][-1]["content"])["criterion"] for r in kept}
    assert kinds == {"awards", "scholarly_articles"}              # only labels that agree with the document's kind
    v2.cmd_build(args(d))
    summary = json.loads((tmp_path / "v2" / "data" / "summary.json").read_text())
    assert summary["train"]["article"] == 4 and "classify" in summary["train"] and "write" in summary["train"]
