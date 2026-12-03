"""Safety net for Docling conversion.

Docling's layout model occasionally labels a page region (for example a dense
table) as a picture and drops its text. We detect this by comparing Docling's
output with the PDF's own embedded text layer. If too much is missing, the
page content is rebuilt with pdfplumber and appended to the same
DoclingDocument as proper text and table items, so both the markdown output
and Docling's chunker see it.
"""
import logging

import pdfplumber
import pypdfium2 as pdfium
from docling_core.types.doc import DocItemLabel, DoclingDocument, TableCell, TableData

log = logging.getLogger(__name__)


def count_letters(text):
    return sum(ch.isalnum() for ch in text)


def embedded_text(pdf_path):
    """Text stored inside the PDF itself (empty for scanned pages)."""
    pdf = pdfium.PdfDocument(pdf_path)
    try:
        return "\n".join(page.get_textpage().get_text_range() for page in pdf)
    finally:
        pdf.close()


def needs_recovery(doc, pdf_path, ratio):
    """True when Docling kept clearly less text than the PDF contains."""
    docling_n = count_letters(doc.export_to_markdown())
    pdf_n = count_letters(embedded_text(pdf_path))
    missing = pdf_n > 200 and docling_n < ratio * pdf_n
    if missing:
        log.warning("Docling kept %d of %d letters", docling_n, pdf_n)
    return missing


def _table_data(rows):
    rows = [[("" if c is None else str(c)).replace("\n", " ").strip() for c in r]
            for r in rows if r and any(c not in (None, "") for c in r)]
    if not rows:
        return None
    width = max(len(r) for r in rows)
    cells = []
    for i, row in enumerate(rows):
        for j in range(width):
            cells.append(TableCell(
                text=row[j] if j < len(row) else "",
                start_row_offset_idx=i, end_row_offset_idx=i + 1,
                start_col_offset_idx=j, end_col_offset_idx=j + 1,
                column_header=(i == 0),
            ))
    return TableData(num_rows=len(rows), num_cols=width, table_cells=cells)


def append_recovered_content(doc: DoclingDocument, pdf_path):
    """Append pdfplumber's text and tables to the document under a clear heading."""
    doc.add_heading("Recovered from PDF structure", level=1)
    with pdfplumber.open(pdf_path) as pdf:
        for page_no, page in enumerate(pdf.pages, 1):
            tables = page.find_tables()
            boxes = [t.bbox for t in tables]

            def outside_tables(obj):
                if obj.get("object_type") != "char":
                    return True
                x = (obj["x0"] + obj["x1"]) / 2
                y = (obj["top"] + obj["bottom"]) / 2
                return not any(b[0] <= x <= b[2] and b[1] <= y <= b[3] for b in boxes)

            text = (page.filter(outside_tables).extract_text() or "").strip()
            table_data = [d for d in (_table_data(t.extract()) for t in tables) if d]
            if not text and not table_data:
                continue
            doc.add_heading(f"Page {page_no}", level=2)
            for paragraph in (p.strip() for p in text.split("\n\n")):
                if paragraph:
                    doc.add_text(label=DocItemLabel.TEXT, text=paragraph)
            for data in table_data:
                doc.add_table(data=data)
    return doc
