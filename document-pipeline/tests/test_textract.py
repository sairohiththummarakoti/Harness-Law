"""Hybrid PDFs: Textract page parsing, page runs, merge order and fallback (offline, no AWS)."""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
pytest.importorskip("pymupdf")

import textract_pages  # noqa: E402
from docling_core.types.doc import DocItemLabel, DoclingDocument, ProvenanceItem, BoundingBox, Size  # noqa: E402


def box(left=0.1, top=0.1):
    return {"BoundingBox": {"Left": left, "Top": top, "Width": 0.8, "Height": 0.05}}


def fake_response():
    """Title, header (furniture), a paragraph of two lines, a list with one nested item, page number."""
    blocks = [
        {"Id": "t", "BlockType": "LAYOUT_TITLE", "Geometry": box(), "Relationships": [{"Type": "CHILD", "Ids": ["l1"]}]},
        {"Id": "h", "BlockType": "LAYOUT_HEADER", "Geometry": box(top=0.01), "Relationships": [{"Type": "CHILD", "Ids": ["l2"]}]},
        {"Id": "p", "BlockType": "LAYOUT_TEXT", "Geometry": box(top=0.3), "Relationships": [{"Type": "CHILD", "Ids": ["l3", "l4"]}]},
        {"Id": "li", "BlockType": "LAYOUT_LIST", "Geometry": box(top=0.5), "Relationships": [{"Type": "CHILD", "Ids": ["it"]}]},
        {"Id": "it", "BlockType": "LAYOUT_TEXT", "Geometry": box(top=0.5), "Relationships": [{"Type": "CHILD", "Ids": ["l5"]}]},
        {"Id": "n", "BlockType": "LAYOUT_PAGE_NUMBER", "Geometry": box(top=0.95), "Relationships": [{"Type": "CHILD", "Ids": ["l6"]}]},
        {"Id": "l1", "BlockType": "LINE", "Text": "Tesla and SpaceX"},
        {"Id": "l2", "BlockType": "LINE", "Text": "CORPORATE STRATEGY"},
        {"Id": "l3", "BlockType": "LINE", "Text": "On December 7, 2026, Tesla disclosed"},
        {"Id": "l4", "BlockType": "LINE", "Text": "that the talks had ended."},
        {"Id": "l5", "BlockType": "LINE", "Text": "1. Valuation was the obstacle"},
        {"Id": "l6", "BlockType": "LINE", "Text": "Page 3 of 11"},
    ]
    return {"Blocks": blocks}


def test_page_document_keeps_reading_order_and_drops_furniture():
    doc = textract_pages.page_document(fake_response(), page_no=3, width=612, height=792)
    texts = [t.text for t in doc.texts]
    assert texts == ["Tesla and SpaceX", "On December 7, 2026, Tesla disclosed\nthat the talks had ended.",
                     "1. Valuation was the obstacle"]
    assert all(t.prov[0].page_no == 3 for t in doc.texts)
    assert doc.texts[0].label == DocItemLabel.TITLE or doc.texts[0].label == DocItemLabel.SECTION_HEADER
    assert list(doc.pages) == [3]


def test_runs():
    assert textract_pages.runs(6, [3, 4, 6]) == [("text", 1, 2), ("scanned", 3, 4), ("text", 5, 5), ("scanned", 6, 6)]
    assert textract_pages.runs(2, []) == [("text", 1, 2)]


def _text_doc(first, last):
    d = DoclingDocument(name="docling")
    for p in range(first, last + 1):
        d.add_page(page_no=p, size=Size(width=612, height=792))
        d.add_text(label=DocItemLabel.TEXT, text=f"docling page {p}", prov=ProvenanceItem(
            page_no=p, charspan=(0, 14), bbox=BoundingBox(l=0, t=0, r=1, b=1)))
    return d


def test_hybrid_merge_keeps_page_order(monkeypatch):
    import windows
    import worker
    monkeypatch.setattr(windows, "page_count", lambda path: 5)
    calls = []

    class FakeConverter:
        def convert(self, path, page_range):
            calls.append(page_range)
            return type("R", (), {"document": _text_doc(*page_range)})()
    monkeypatch.setattr(worker, "_converters", {False: FakeConverter()})
    scanned = [textract_pages.page_document(fake_response(), p, 612, 792) for p in (2, 3)]
    doc = worker.convert_hybrid("x.pdf", scanned)
    pages = [t.prov[0].page_no for t in doc.texts]
    assert pages == sorted(pages) and set(pages) == {1, 2, 3, 4, 5}
    assert calls == [(1, 1), (4, 5)]                      # Docling only reads the text pages


def test_textract_failure_falls_back_to_docling_ocr(monkeypatch):
    import worker
    monkeypatch.setattr(textract_pages, "scanned_pages_documents",
                        lambda *a: (_ for _ in ()).throw(RuntimeError("AccessDenied textract:AnalyzeDocument")))
    timer = worker.StepTimer()
    assert worker.convert_with_textract("x.pdf", [2], "x.pdf", timer) is None
    assert timer.steps[-1]["step"] == "textract" and "AccessDenied" in timer.steps[-1]["error"]
