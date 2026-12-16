import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distill"))
import harness_document as hd  # noqa: E402

BASE = {"publication_type": "journal_article", "title": "Comparison of IoT Communication Protocols Using Anomaly Detection",
        "authors": ["Akashdeep Bhardwaj", "Keshav Kaushik", "Salil Bharany"], "beneficiary_position": 2,
        "corresponding_author": False, "orcid": None, "affiliation": None, "venue": "Processes", "volume": "10",
        "issue": None, "article_number_or_pages": "1952", "issue_year": 2022, "first_online": "27 September 2022",
        "doi": "10.3390/pr10101952", "contribution_roles": ["Conceptualization", "methodology", "software"],
        "research_question": "How do IoT protocols compare under anomaly detection?",
        "method": "Simulated attacks on three smart-home setups.",
        "results": ["97.7% accuracy for IoT Home #1"], "data_statement": "Available on request.", "retracted": False,
        "quotes": [{"field": "contribution_roles", "quote": "Conceptualization, A.B., K.K. and S.B."}]}


def pairs(tmp_path):
    recs = [BASE,
            {**BASE, "title": "Demystifying quantum blockchain for healthcare", "authors": ["Keshav Kaushik", "Adarsh Kumar"],
             "beneficiary_position": 1, "corresponding_author": True, "venue": None, "doi": None, "issue_year": 2022},
            {**BASE, "title": "Role of Blockchain in Forestalling Pandemics", "publication_type": "conference_paper"},
            {**BASE, "title": "Retracted thing", "retracted": True}]
    p = tmp_path / "pairs.jsonl"
    p.write_text("\n".join(json.dumps({"messages": [{}, {}, {"content": json.dumps(r)}],
                                       "meta": {"doc_id": f"d{i}", "file_name": f"paper{i}.pdf"}}) for i, r in enumerate(recs)))
    return p


class FakeS3:
    def __init__(self):
        self.objects = {}

    def upload_file(self, path, bucket, key, ExtraArgs):
        self.objects[key] = Path(path).read_bytes()

    def get_object(self, Bucket, Key):
        import io
        if Key not in self.objects:
            raise KeyError(Key)
        return {"Body": io.BytesIO(self.objects[Key])}

    def put_object(self, Bucket, Key, Body, ContentType, Tagging):
        self.objects[Key] = Body


def test_select_write_layout_publish(tmp_path):
    def writer(message):
        if "quantum" in message:   # invents a number -> must be replaced by the plain paragraph
            return json.dumps({"authorship": "Cited 412 times.", "scholarly_work": "A review."}), {}
        return json.dumps({"authorship": "Keshav Kaushik is the second of three authors; Processes 10, 1952 (2022).",
                           "scholarly_work": "The study reports 97.7% accuracy."}), {}
    s3 = FakeS3()
    out = hd.main(["--pairs", str(pairs(tmp_path)), "--beneficiary", "Keshav Kaushik", "--owner", "abc123",
                   "--out", str(tmp_path / "docs")], ask=writer, s3=s3)
    assert out.exists() and out.read_bytes()[:4] == b"%PDF"
    index = json.loads(s3.objects["users/abc123/harness-documents/index.json"])
    entry = index["documents"][0]
    assert entry["papers"] == 2 and entry["file"].startswith("authorship-keshav-kaushik-")
    assert f"users/abc123/harness-documents/{entry['file']}" in s3.objects


def test_number_check_and_selection(tmp_path):
    use, skip = hd.select(hd.load_records(pairs(tmp_path)))
    assert [r["rec"]["title"][:12] for r in use] == ["Comparison o", "Demystifying"]
    assert sorted(w for _, w in skip) == ["conference paper", "retracted"]
    assert hd.numbers_ok("97.7% accuracy in 2022", BASE) and not hd.numbers_ok("cited 412 times", BASE)
