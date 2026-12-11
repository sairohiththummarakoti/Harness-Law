"""Hybrid PDFs: AWS Textract reads the scanned pages, Docling (OCR off) the text pages.

Only the pages PyMuPDF marked as scanned are rendered to an image and sent to Textract's
synchronous AnalyzeDocument (LAYOUT), one page per call, a few in parallel. Each page becomes a
small DoclingDocument with the right page number, headings and paragraphs in reading order, so it
can be joined with Docling's output (DoclingDocument.concatenate keeps page numbers) and chunked
exactly like any other document.
"""
from concurrent.futures import ThreadPoolExecutor

import boto3
from botocore.config import Config
from docling_core.types.doc import BoundingBox, CoordOrigin, DocItemLabel, DoclingDocument, ProvenanceItem, Size

import settings

_textract = None

# Textract LAYOUT block -> how it goes into the document (None = page furniture, left out)
LAYOUT_LABELS = {
    "LAYOUT_TITLE": "title",
    "LAYOUT_SECTION_HEADER": "heading",
    "LAYOUT_TEXT": "text",
    "LAYOUT_LIST": "text",
    "LAYOUT_TABLE": "text",
    "LAYOUT_KEY_VALUE": "text",
    "LAYOUT_FIGURE": "text",
    "LAYOUT_HEADER": None,
    "LAYOUT_FOOTER": None,
    "LAYOUT_PAGE_NUMBER": None,
}


def client():
    global _textract
    if _textract is None:
        _textract = boto3.client("textract", config=Config(retries={"max_attempts": 8, "mode": "adaptive"}))
    return _textract


def runs(n_pages, scanned_pages):
    """[("text", 1, 2), ("scanned", 3, 4), ("text", 5, 9)]: consecutive pages of the same kind."""
    scanned = set(scanned_pages)
    out = []
    for page in range(1, n_pages + 1):
        kind = "scanned" if page in scanned else "text"
        if out and out[-1][0] == kind and out[-1][2] == page - 1:
            out[-1] = (kind, out[-1][1], page)
        else:
            out.append((kind, page, page))
    return out


def render_page(pdf_path, page_no, dpi=None):
    """(image bytes, page width, page height in points) for one page."""
    import pymupdf

    dpi = dpi or settings.TEXTRACT_DPI
    with pymupdf.open(pdf_path) as pdf:
        page = pdf[page_no - 1]
        pix = page.get_pixmap(dpi=dpi)
        image = pix.tobytes("png")
        if len(image) > 9_500_000:                 # Textract's synchronous limit is 10 MB
            image = pix.tobytes("jpg", jpg_quality=85)
        return image, page.rect.width, page.rect.height


def analyze(image):
    return client().analyze_document(Document={"Bytes": image}, FeatureTypes=["LAYOUT"])


def page_document(response, page_no, width, height, name="textract"):
    """DoclingDocument for one page from a Textract LAYOUT response."""
    blocks = {b["Id"]: b for b in response.get("Blocks", [])}
    doc = DoclingDocument(name=name)
    doc.add_page(page_no=page_no, size=Size(width=width, height=height))

    def child_text(block):
        ids = [i for rel in block.get("Relationships", []) if rel["Type"] == "CHILD" for i in rel["Ids"]]
        parts = []
        for i in ids:
            child = blocks.get(i, {})
            if child.get("BlockType") == "LINE":
                parts.append(child.get("Text", ""))
            elif child.get("BlockType", "").startswith("LAYOUT_"):
                parts.append(child_text(child))      # e.g. list items inside a list
        return "\n".join(p for p in parts if p)

    def prov(block, text):
        box = block.get("Geometry", {}).get("BoundingBox", {})
        left, top = box.get("Left", 0) * width, box.get("Top", 0) * height
        return ProvenanceItem(page_no=page_no, charspan=(0, len(text)), bbox=BoundingBox(
            l=left, t=top, r=left + box.get("Width", 0) * width, b=top + box.get("Height", 0) * height,
            coord_origin=CoordOrigin.TOPLEFT))

    nested = {i for b in blocks.values() if b.get("BlockType", "").startswith("LAYOUT_")
              for rel in b.get("Relationships", []) if rel["Type"] == "CHILD" for i in rel["Ids"]}
    for block in response.get("Blocks", []):             # Textract returns layout in reading order
        kind = LAYOUT_LABELS.get(block.get("BlockType"))
        if kind is None or block["Id"] in nested:
            continue
        text = child_text(block).strip()
        if not text:
            continue
        if kind == "title":
            doc.add_heading(text, level=1, prov=prov(block, text))
        elif kind == "heading":
            doc.add_heading(text, level=2, prov=prov(block, text))
        else:
            doc.add_text(label=DocItemLabel.TEXT, text=text, prov=prov(block, text))
    return doc


def scanned_pages_documents(pdf_path, page_numbers, name="textract"):
    """One DoclingDocument per scanned page (in page order), read by Textract in parallel."""
    def one(page_no):
        image, width, height = render_page(pdf_path, page_no)
        return page_document(analyze(image), page_no, width, height, name)

    with ThreadPoolExecutor(max_workers=settings.TEXTRACT_PARALLEL) as pool:
        return list(pool.map(one, page_numbers))
