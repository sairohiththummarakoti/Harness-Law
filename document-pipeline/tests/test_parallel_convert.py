"""Parallel conversion: plan, remote copies, slow/failed copies, Textract alongside, page order (offline)."""
import json
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
pytest.importorskip("pymupdf")

from docling_core.types.doc import BoundingBox, DocItemLabel, DoclingDocument, ProvenanceItem, Size  # noqa: E402

import parallel_convert as pc  # noqa: E402
import worker  # noqa: E402


def doc(first, last, tag="docling"):
    d = DoclingDocument(name=tag)
    for p in range(first, last + 1):
        d.add_page(page_no=p, size=Size(width=612, height=792))
        d.add_text(label=DocItemLabel.TEXT, text=f"{tag} page {p}", prov=ProvenanceItem(
            page_no=p, charspan=(0, 5), bbox=BoundingBox(l=0, t=0, r=1, b=1)))
    return d


def test_plan_groups_pages_into_at_most_max_parts():
    native = pc.plan(12, "native", [], size=5, max_parts=4)["groups"]
    assert [g["ranges"] for g in native] == [[(1, 4)], [(5, 8)], [(9, 12)]] and not native[0]["ocr"]
    assert [g["ranges"] for g in pc.plan(100, "native", [], size=5, max_parts=4)["groups"]] == \
        [[(1, 25)], [(26, 50)], [(51, 75)], [(76, 100)]]
    assert pc.plan(7, "scanned", list(range(1, 8)), size=5)["groups"][0]["ocr"] is True
    scanned = pc.plan(4, "scanned", [1, 2, 3, 4], max_parts=4)["groups"]          # OCR: one page per part
    assert [g["ranges"] for g in scanned] == [[(1, 1)], [(2, 2)], [(3, 3)], [(4, 4)]] and scanned[0]["ocr"]
    hybrid = pc.plan(20, "hybrid", [5, 6, 8, 11, 13, 18], size=5, max_parts=4)
    assert [g["ranges"] for g in hybrid["groups"]] == [[(1, 4), (7, 7)], [(9, 10), (12, 12), (14, 15)],
                                                       [(16, 17), (19, 20)]]
    assert hybrid["textract_pages"] == [5, 6, 8, 11, 13, 18]
    assert [g["ranges"] for g in pc.plan(4, "hybrid", [2], textract=False, size=5)["groups"]] == [[(1, 4)]]


def run(the_plan, remote=None, textract=None, hedge_s=5):
    timer, local_calls = worker.StepTimer(), []

    def local(ranges, o):
        local_calls.append((tuple(ranges), o))
        return {a: doc(a, b, "here") for a, b in ranges}

    def default_remote(ranges, o):
        return {a: doc(a, b, "copy") for a, b in ranges}, {"seconds": 1.0}
    parts, stats = pc.run(the_plan, local, remote or default_remote,
                          textract or (lambda pages: [doc(p, p, "textract") for p in pages]), timer, hedge_s=hedge_s)
    return pc.join(parts), stats, local_calls, timer


def pages_and_sources(d):
    return [(t.prov[0].page_no, t.text.split()[0]) for t in d.texts]


def test_parts_run_on_copies_and_join_in_page_order():
    d, stats, local_calls, timer = run(pc.plan(20, "hybrid", [5, 6, 8, 11, 13, 18], size=5, max_parts=4))
    got = pages_and_sources(d)
    assert [p for p, _ in got] == list(range(1, 21))
    assert {p for p, s in got if s == "textract"} == {5, 6, 8, 11, 13, 18}
    assert {p for p, s in got if s == "here"} == {1, 2, 3, 4, 7}
    assert local_calls == [(((1, 4), (7, 7)), False)] and stats["remote_ok"] == 2
    names = [s["step"] for s in timer.steps]
    assert "textract" in names and names.count("docling_part") == 3 and "docling_convert" in names


def test_failed_copy_is_converted_here():
    def remote(ranges, o):
        raise RuntimeError("Lambda throttled")
    d, stats, local_calls, _ = run(pc.plan(10, "native", [], size=5), remote=remote)
    assert stats["remote_failed"] == 1 and local_calls == [(((1, 5),), False), (((6, 10),), False)]
    assert [p for p, _ in pages_and_sources(d)] == list(range(1, 11))


def test_slow_copy_is_converted_here_after_the_hedge_time():
    def remote(ranges, o):
        time.sleep(1.5)                       # e.g. a cold container
        return {a: doc(a, b, "copy") for a, b in ranges}, {}
    started = time.time()
    d, stats, local_calls, _ = run(pc.plan(10, "native", [], size=5), remote=remote, hedge_s=0.2)
    assert stats["remote_hedged"] == 1 and (((6, 10),), False) in local_calls
    assert time.time() - started < 1.4       # did not wait for the slow copy
    assert {s for _, s in pages_and_sources(d)} == {"here"}


def test_textract_failure_ocrs_those_pages_with_docling():
    def textract(pages):
        raise RuntimeError("AccessDenied")
    d, stats, local_calls, timer = run(pc.plan(6, "hybrid", [3, 4], size=5), textract=textract)
    assert stats["textract_failed"] and (((3, 4),), True) in local_calls
    assert [p for p, _ in pages_and_sources(d)] == list(range(1, 7))
    assert any(s["step"] == "textract" and "AccessDenied" in s.get("error", "") for s in timer.steps)


def test_remote_round_trip_through_the_worker_handler(monkeypatch, tmp_path):
    """convert_remote -> Lambda invoke -> handler(convert_pages) -> DoclingDocument back."""
    key = ("users/" + "a" * 64 + "/case1/files/" + "b" * 64 + "/upload-" + "c" * 64 + "-x.pdf")

    class FakeConverter:
        def convert(self, path, page_range):
            return type("R", (), {"document": doc(*page_range, tag="copy")})()

    class FakeLambda:
        def invoke(self, FunctionName, InvocationType, Payload):
            out = worker.handler(json.loads(Payload), None)
            return {"Payload": type("P", (), {"read": lambda self: json.dumps(out).encode()})()}

    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "evidence-worker")
    monkeypatch.setattr(worker, "_converters", {False: FakeConverter()})
    monkeypatch.setattr(worker, "_lambda", FakeLambda())
    monkeypatch.setattr(worker.os.path, "exists", lambda p: True)       # PDF already in /tmp
    docs, facts = worker.convert_remote("bucket", key, [(6, 8), (10, 10)], False)
    assert sorted(docs) == [6, 10] and sorted(docs[6].pages) == [6, 7, 8] and "seconds" in facts
    assert docs[10].texts[0].text == "copy page 10"


def test_warm_ping_loads_models(monkeypatch):
    loaded = []
    monkeypatch.setattr(worker, "_converters", {})
    monkeypatch.setattr(worker, "converter", lambda ocr=None: loaded.append(ocr))
    monkeypatch.setattr(worker.settings, "WARM_OCR", True)
    assert worker.handler({"warm": 1}, None)["warm"] == 1 and loaded == [False, True]


def test_scanned_pdfs_can_go_to_textract(monkeypatch):
    monkeypatch.setattr(pc.settings, "SCANNED_ROUTE", "textract")
    the_plan = pc.plan(4, "scanned", [1, 2, 3, 4])
    assert the_plan == {"groups": [], "textract_pages": [1, 2, 3, 4]}
    d, stats, local_calls, _ = run(the_plan)
    assert local_calls == [] and [p for p, _ in pages_and_sources(d)] == [1, 2, 3, 4]
    assert {s for _, s in pages_and_sources(d)} == {"textract"}
