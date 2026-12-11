"""Convert long PDFs a few pages at a time to keep Lambda's memory peak low.

Docling converts a page range with `converter.convert(path, page_range=(first, last))`
(1-based, inclusive). The parts are joined with Docling's own
`DoclingDocument.concatenate`, which keeps page numbers and order.
"""
import gc

import pypdfium2 as pdfium
from docling_core.types.doc import DoclingDocument


def page_count(pdf_path):
    pdf = pdfium.PdfDocument(pdf_path)
    try:
        return len(pdf)
    finally:
        pdf.close()


def page_windows(n_pages, window):
    """[(1, 5), (6, 10), ...]; one window for everything when window <= 0."""
    if window <= 0 or n_pages <= window:
        return [(1, max(n_pages, 1))]
    return [(start, min(start + window - 1, n_pages)) for start in range(1, n_pages + 1, window)]


def convert_in_windows(convert_range, pdf_path, window):
    """convert_range(path, (first, last)) -> DoclingDocument. Returns one joined document."""
    ranges = page_windows(page_count(pdf_path), window)
    if len(ranges) == 1:
        return convert_range(pdf_path, ranges[0])
    parts = []
    for page_range in ranges:
        parts.append(convert_range(pdf_path, page_range))
        gc.collect()  # free the previous window's page images before the next one
    return DoclingDocument.concatenate(parts)


def convert_pages_in_windows(convert_range, pdf_path, first, last, window):
    """Like convert_in_windows, for pages first..last only (1-based, inclusive). Returns a list of parts."""
    n = last - first + 1
    return [convert_range(pdf_path, (first + a - 1, first + b - 1)) for a, b in page_windows(n, window)]
