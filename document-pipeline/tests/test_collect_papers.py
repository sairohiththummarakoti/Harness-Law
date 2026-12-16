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
        if url.endswith("/authors/orcid:0000-0003-3777-765X"):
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
    assert len(list((tmp_path / "pdfs").glob("*.pdf"))) == 74
    with open(tmp_path / "papers.csv") as f:
        assert len(list(csv.DictReader(f))) == 150
    # second run keeps existing files without downloading again
    rows2 = cp.main(["--orcid", "0000-0003-3777-765X", "--out", str(tmp_path), "--api-key", "k"])
    assert sum(r["status"] == "downloaded" for r in rows2) == 74
