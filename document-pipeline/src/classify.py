"""Decision layer before Docling: is a PDF native text, fully scanned, or a mix?

PyMuPDF reads each page's text layer and image coverage (milliseconds per page, no models):
  text page     enough characters in the text layer
  scanned page  (almost) no text, and images cover a large part of the page
  empty page    neither (blank, or vector drawings only); ignored for the decision

  native   no scanned pages               -> Docling with OCR off
  scanned  no text pages, >= 1 scanned    -> Docling with OCR on
  hybrid   both                           -> AWS Textract for the scanned pages, Docling (OCR off) for
                                            the rest (textract_pages.py); HYBRID_ROUTE=docling -> OCR on

Licence note: PyMuPDF is AGPL-3.0 (commercial licence from Artifex). Only this module uses it, so it
can be swapped for pypdfium2 (permissive) without touching the rest of the pipeline.
"""
import settings


def _image_coverage(page):
    area = abs(page.rect) or 1.0
    covered = 0.0
    for info in page.get_image_info():
        x0, y0, x1, y1 = info["bbox"]
        covered += max(0.0, x1 - x0) * max(0.0, y1 - y0)
    return min(covered / area, 1.0)


def classify_page(page, min_chars=None, min_image_cover=None):
    min_chars = settings.SCANNED_MIN_CHARS if min_chars is None else min_chars
    min_image_cover = settings.SCANNED_MIN_IMAGE_COVER if min_image_cover is None else min_image_cover
    chars = len(page.get_text("text").strip())
    if chars >= min_chars:
        return "text"
    return "scanned" if _image_coverage(page) >= min_image_cover else "empty"


def classify_pdf(path):
    """{"pdf_type": native|scanned|hybrid, "text_pages", "scanned_pages", "empty_pages", "scanned_page_numbers"}"""
    import pymupdf

    counts = {"text": 0, "scanned": 0, "empty": 0}
    scanned_pages = []
    with pymupdf.open(path) as pdf:
        for number, page in enumerate(pdf, 1):
            kind = classify_page(page)
            counts[kind] += 1
            if kind == "scanned":
                scanned_pages.append(number)
    if counts["scanned"] == 0:
        pdf_type = "native"
    elif counts["text"] == 0:
        pdf_type = "scanned"
    else:
        pdf_type = "hybrid"
    return {"pdf_type": pdf_type, "text_pages": counts["text"], "scanned_pages": counts["scanned"],
            "empty_pages": counts["empty"], "scanned_page_numbers": scanned_pages}


def ocr_for(pdf_type):
    """Docling OCR setting for a PDF type (hybrid: for the whole PDF when Textract is not used)."""
    return pdf_type != "native"


def route_for(pdf_type):
    """Route name shown in the trace."""
    hybrid = "textract + docling-ocr-off" if settings.HYBRID_ROUTE == "textract" else "docling-ocr-on"
    scanned = "textract" if settings.SCANNED_ROUTE == "textract" else "docling-ocr-on"
    return {"native": "docling-ocr-off", "scanned": scanned, "hybrid": hybrid}[pdf_type]
