import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distill"))
import collect_papers as cp  # noqa: E402

ME = "https://openalex.org/A111"


def work(i, pdf=None, oa=True):
    return {"id": f"https://openalex.org/W{i}", "doi": f"https://doi.org/10.1/x{i}", "display_name": f"Paper {i}",
            "publication_year": 2023, "type": "article", "is_retracted": i == 3, "cited_by_count": i,
            "primary_location": {"source": {"display_name": "Electronics", "type": "journal"}},
            "open_access": {"is_oa": oa, "oa_status": "gold" if oa else "closed"},
            "best_oa_location": {"pdf_url": pdf} if pdf else None, "locations": [],
            "authorships": [{"author": {"id": "https://openalex.org/A9", "display_name": "A. Bhardwaj"}},
                            {"author": {"id": ME, "display_name": "Keshav Kaushik"}},
                            {"author": {"id": None, "display_name": None}, "raw_author_name": "X. Y"}]}


class Resp:
    def __init__(self, status=200, json=None, content=b""):
        self.status_code, self._json, self.content = status, json, content

    def json(self):
        return self._json

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


class FakeSession:
    headers = {}

    def __init__(self):
        self.works = [work(i, pdf=f"https://pub/{i}.pdf" if i % 2 else None, oa=bool(i % 2)) for i in range(1, 151)]

    def get(self, url, params=None, **kw):
        if url.endswith("/authors/orcid:0000-0003-3777-765X") or url.endswith("/authors/A111"):
            return Resp(json={"id": ME, "display_name": "Keshav Kaushik", "works_count": 150})
        if url.endswith("/works"):
            p = params["page"]
            return Resp(json={"meta": {"count": 150}, "results": self.works[(p - 1) * 100: p * 100]})
        if url == "https://pub/5.pdf":
            return Resp(content=b"<html>blocked</html>")
        return Resp(content=b"%PDF-1.7 fake")


def test_collect_lists_pages_downloads_and_flags_manual(tmp_path, monkeypatch):
    monkeypatch.setattr(cp, "session", lambda m: FakeSession())
    monkeypatch.setattr(cp.time, "sleep", lambda s: None)
    rows = cp.main(["--orcid", "0000-0003-3777-765X", "--out", str(tmp_path), "--api-key", "k"])
    assert len(rows) == 150
    status = {r["n"]: r["status"] for r in rows}
    assert status[1] == "downloaded" and status[2] == "manual: no open-access PDF"
    assert status[5].startswith("manual: not_a_pdf")
    assert rows[0]["position"] == 2 and rows[2]["retracted"] is True
    assert status[3] == "skipped: retracted"
    assert len(list((tmp_path / "pdfs").glob("*.pdf"))) == 73
    with open(tmp_path / "papers.csv") as f:
        assert len(list(csv.DictReader(f))) == 150
    # second run keeps existing files without downloading again
    rows2 = cp.main(["--orcid", "0000-0003-3777-765X", "--out", str(tmp_path), "--api-key", "k"])
    assert sum(r["status"] == "downloaded" for r in rows2) == 73


def test_candidates_caps_types_and_manifest(tmp_path, monkeypatch):
    monkeypatch.setattr(cp, "session", lambda m: FakeSession())
    monkeypatch.setattr(cp.time, "sleep", lambda s: None)
    monkeypatch.setattr(cp, "surname_in_pdf", lambda path, name: "Paper-7_" not in path.name)
    cand = tmp_path / "candidates.csv"
    cand.write_text("author_id,name\nA111,Keshav Kaushik\n")
    m = cp.main(["--candidates", str(cand), "--out", str(tmp_path / "t"), "--api-key", "k",
                 "--types", "article", "--max-downloads", "5", "--check-name"])
    assert m[0]["case"] == "training-keshav-kaushik" and m[0]["pdfs"] == 5
    folder = tmp_path / "t" / "keshav-kaushik"
    assert len(list((folder / "pdfs").glob("*.pdf"))) == 5
    assert len(list((folder / "not-theirs").glob("*.pdf"))) == 1          # paper 7 lacked the name
    assert (tmp_path / "t" / "manifest.csv").exists()


def test_find_researchers_ranks_and_filters(tmp_path, monkeypatch):
    import find_researchers as fr

    class S:
        headers = {}

        def get(self, url, params=None, **kw):
            if url.endswith("/works"):
                return Resp(json={"group_by": [
                    {"key": "https://openalex.org/A1", "key_display_name": "Asha Rao", "count": 30},
                    {"key": "https://openalex.org/A2", "key_display_name": "Big Lab", "count": 40},
                    {"key": "https://openalex.org/A5017964817", "key_display_name": "Keshav Kaushik", "count": 50},
                    {"key": "https://openalex.org/A3", "key_display_name": "Few Papers", "count": 2}]})
            aid = url.rsplit("/", 1)[-1]
            return Resp(json={"display_name": {"A1": "Asha Rao", "A2": "Big Lab"}[aid],
                              "works_count": {"A1": 120, "A2": 5000}[aid], "orcid": "https://orcid.org/0000-1",
                              "last_known_institutions": [{"display_name": "IIT X", "country_code": "IN"}]})
    monkeypatch.setattr(fr.cp, "session", lambda m: S())
    rows = fr.main(["--query", "intrusion detection", "--out", str(tmp_path / "c.csv"), "--api-key", "k"])
    assert [r["name"] for r in rows] == ["Asha Rao"]       # Keshav skipped, merged profile and tiny ones out
    assert rows[0]["orcid"] == "0000-1" and rows[0]["country"] == "IN"


def test_name_variants_need_more_than_the_surname():
    v = cp.name_variants("Ashok Kumar Das")
    assert {"ashokkumardas", "ashokdas", "akdas", "adas", "dasashok", "dasa"} <= v
    assert "das" not in v
    assert cp.name_variants("Keshav Kaushik") >= {"keshavkaushik", "kkaushik", "kaushikk"}


def test_profile_of_someone_else_is_skipped_early(tmp_path, monkeypatch):
    monkeypatch.setattr(cp, "session", lambda m: FakeSession())
    monkeypatch.setattr(cp.time, "sleep", lambda s: None)
    monkeypatch.setattr(cp, "surname_in_pdf", lambda path, name: False)
    cand = tmp_path / "candidates.csv"
    cand.write_text("author_id,name\nA111,S Zaky Mohamed\n")
    m = cp.main(["--candidates", str(cand), "--out", str(tmp_path / "t"), "--api-key", "k", "--check-name"])
    assert m == []                                              # nobody with PDFs in the manifest
    moved = list((tmp_path / "t" / "s-zaky-mohamed" / "not-theirs").glob("*.pdf"))
    assert len(moved) == 8                                      # gave up after 8, not 73
    assert (tmp_path / "t" / "manifest.csv").exists()
