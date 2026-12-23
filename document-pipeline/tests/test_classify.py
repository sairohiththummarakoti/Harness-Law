"""PyMuPDF decision layer: native / scanned / hybrid PDFs (generated on the fly, no files needed)."""
import io
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
pymupdf = pytest.importorskip("pymupdf")

import classify  # noqa: E402

TEXT = "Dr. Raman judged the 2025 Medical AI Challenge and reviewed 40 submissions. " * 3


def _png():
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 260), False)
    pix.clear_with(200)
    return pix.tobytes("png")


def make_pdf(tmp_path, pages):
    doc = pymupdf.open()
    for kind in pages:
        page = doc.new_page()
        if kind == "text":
            page.insert_textbox(page.rect + (50, 50, -50, -50), TEXT)
        elif kind == "scanned":
            page.insert_image(page.rect, stream=_png())
    path = tmp_path / "x.pdf"
    doc.save(path)
    return str(path)


@pytest.mark.parametrize("pages,pdf_type,ocr", [
    (["text", "text"], "native", False),
    (["text", "empty"], "native", False),            # blank pages do not need OCR
    (["scanned", "scanned"], "scanned", True),
    (["text", "scanned", "text"], "hybrid", True),
])
def test_classify(tmp_path, pages, pdf_type, ocr):
    result = classify.classify_pdf(make_pdf(tmp_path, pages))
    assert result["pdf_type"] == pdf_type
    assert result["text_pages"] == pages.count("text")
    assert result["scanned_pages"] == pages.count("scanned")
    assert classify.ocr_for(result["pdf_type"]) is ocr


def test_hybrid_lists_scanned_pages(tmp_path):
    result = classify.classify_pdf(make_pdf(tmp_path, ["text", "scanned", "text", "scanned"]))
    assert result["scanned_page_numbers"] == [2, 4]
