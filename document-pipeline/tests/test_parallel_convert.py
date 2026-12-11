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


def test_plan_native_scanned_hybrid():
    assert pc.plan(12, "native", [], size=5)["ranges"] == [(1, 5, False), (6, 10, False), (11, 12, False)]
    assert pc.plan(7, "scanned", [1, 2, 3, 4, 5, 6, 7], size=5)["ranges"] == [(1, 5, True), (6, 7, True)]
    hybrid = pc.plan(12, "hybrid", [5, 6], size=5)
    assert hybrid == {"ranges": [(1, 4, False), (7, 11, False), (12, 12, False)], "textract_pages": [5, 6]}
    assert pc.plan(4, "hybrid", [2], textract=False, size=5)["ranges"] == [(1, 4, True)]


def run(the_plan, remote=None, textract=None, hedge_s=5):
    timer, local_calls = worker.StepTimer(), []

    def local(a, b, o):
        local_calls.append((a, b, o))
        return doc(a, b, "here")
    parts, stats = pc.run(the_plan, local, remote or (lambda a, b, o: (doc(a, b, "copy"), {"seconds": 1.0})),
                          textract or (lambda pages: [doc(p, p, "textract") for p in pages]), timer, hedge_s=hedge_s)
    return pc.join(parts), stats, local_calls, timer


def pages_and_sources(d):
    return [(t.prov[0].page_no, t.text.split()[0]) for t in d.texts]


def test_ranges_run_on_copies_and_join_in_page_order():
    d, stats, local_calls, timer = run(pc.plan(12, "hybrid", [5, 6], size=5))
    assert pages_and_sources(d) == [(1, "here"), (2, "here"), (3, "here"), (4, "here"), (5, "textract"),
                                    (6, "textract")] + [(p, "copy") for p in range(7, 13)]
    assert local_calls == [(1, 4, False)] and stats["remote_ok"] == 2
    names = [s["step"] for s in timer.steps]
    assert "textract" in names and names.count("docling_part") == 3 and "docling_convert" in names


def test_failed_copy_is_converted_here():
    def remote(a, b, o):
        raise RuntimeError("Lambda throttled")
    d, stats, local_calls, _ = run(pc.plan(10, "native", [], size=5), remote=remote)
    assert stats["remote_failed"] == 1 and local_calls == [(1, 5, False), (6, 10, False)]
    assert [p for p, _ in pages_and_sources(d)] == list(range(1, 11))


def test_slow_copy_is_converted_here_after_the_hedge_time():
    def remote(a, b, o):
        time.sleep(1.5)                       # e.g. a cold container
        return doc(a, b, "copy"), {}
    started = time.time()
    d, stats, local_calls, _ = run(pc.plan(10, "native", [], size=5), remote=remote, hedge_s=0.2)
    assert stats["remote_hedged"] == 1 and (6, 10, False) in local_calls
    assert time.time() - started < 1.4       # did not wait for the slow copy
    assert {s for _, s in pages_and_sources(d)} == {"here"}


def test_textract_failure_ocrs_those_pages_with_docling():
    def textract(pages):
        raise RuntimeError("AccessDenied")
    d, stats, local_calls, timer = run(pc.plan(6, "hybrid", [3, 4], size=5), textract=textract)
    assert stats["textract_failed"] and (3, 4, True) in local_calls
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
    d, facts = worker.convert_remote("bucket", key, 6, 8, False)
    assert sorted(d.pages) == [6, 7, 8] and d.texts[0].text == "copy page 6" and "seconds" in facts


def test_warm_ping_loads_models(monkeypatch):
    loaded = []
    monkeypatch.setattr(worker, "_converters", {})
    monkeypatch.setattr(worker, "converter", lambda ocr=None: loaded.append(ocr))
    assert worker.handler({"warm": 1}, None)["warm"] == 1 and loaded == [False]
