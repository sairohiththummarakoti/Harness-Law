import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distill"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import bulk_upload as bu  # noqa: E402
import evidence_paths as paths  # noqa: E402
import make_pairs  # noqa: E402
from test_distill import RECORD, paper_chunks  # noqa: E402


def manifest(tmp_path, people):
    rows = []
    for case, name, n in people:
        folder = tmp_path / case
        (folder / "pdfs").mkdir(parents=True)
        for i in range(n):
            (folder / "pdfs" / f"2024_Rao_A-very-long-title-about-intrusion-detection-in-iot-networks-{i}_W12345{i}.pdf"
             ).write_bytes(b"%PDF-1.7")
        rows.append({"case": case, "beneficiary": name, "author_id": "A1", "folder": str(folder), "pdfs": n})
    m = tmp_path / "manifest.csv"
    with open(m, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    return m


class FakeS3:
    class exceptions:
        ClientError = KeyError

    def __init__(self):
        self.objects = {}

    def head_object(self, Bucket, Key):
        if Key not in self.objects:
            raise KeyError(Key)

    def upload_file(self, path, bucket, key, ExtraArgs):
        self.objects[key] = ExtraArgs


def test_keys_parse_as_portal_uploads_and_keep_pdf(tmp_path, monkeypatch):
    m = manifest(tmp_path, [("training-asha-rao", "Asha Rao", 3), ("training-li-wei", "Li Wei", 2)])
    s3 = FakeS3()
    monkeypatch.setattr(bu.time, "sleep", lambda s: None)
    jobs = bu.main(["--manifest", str(m)], s3=s3)
    assert len(s3.objects) == 5
    for key, extra in s3.objects.items():
        info = paths.parse_upload_key(key)
        assert info and paths.is_supported(info) and info["extension"] == "pdf"
        assert info["case"].startswith("training-") and info["user_id"] == bu.TRAINING_USER
        assert extra["Tagging"] == "harness-training=true" and len(key) < 300
    assert len({paths.parse_upload_key(k)["file_id"] for k in s3.objects}) == 5   # unique per file
    bu.main(["--manifest", str(m)], s3=s3)                                       # second run: nothing new
    assert len(s3.objects) == 5 and len(jobs) == 5


def test_label_manifest_runs_each_case_with_its_beneficiary(tmp_path, monkeypatch):
    m = manifest(tmp_path, [("training-asha-rao", "Asha Rao", 0), ("training-li-wei", "Li Wei", 0)])
    seen = []

    def chunks_for(args):
        return [dict(c, doc_id=f"{args.case}-p1") for c in paper_chunks()]
    monkeypatch.setattr(make_pairs, "load_chunks", chunks_for)

    def teacher(message):
        seen.append(message.split("\n", 1)[0])
        return json.dumps({**RECORD, "beneficiary_position": None}), {"inputTokens": 10, "outputTokens": 5}
    monkeypatch.setattr(make_pairs, "bedrock_teacher", lambda *a: teacher)
    monkeypatch.setattr(make_pairs, "furniture_for", lambda *a: {})
    s = make_pairs.main(["label", "--task", "article", "--manifest", str(m), "--teacher", "fake",
                         "--out", str(tmp_path / "out")])
    assert seen == ["Beneficiary: Asha Rao", "Beneficiary: Li Wei"]
    assert s["kept"] == 2 and s["documents"] == 2
