"""Runs inside the image during the build (see docker/Dockerfile).

Uses the real Docling models and the real tokenizer. The build fails if:
  - the citation-table PDF loses its table rows (Docling + recovery), or
  - converting a 15-page PDF in page windows loses or reorders pages, or
  - chunking breaks the token limit or the overlap.
"""
import os
import sys

sys.path[:0] = [os.environ.get("LAMBDA_TASK_ROOT", "/var/task"), os.path.dirname(__file__)]

import chunker  # noqa: E402
import pdf_to_text  # noqa: E402
import settings  # noqa: E402
from test_pipeline import long_document  # noqa: E402


def check(condition, message):
    print(("PASS " if condition else "FAIL ") + message)
    if not condition:
        sys.exit(f"SELF-TEST FAILED: {message}")


import classify  # noqa: E402  (PyMuPDF must be installed in the image)
pdf_class = classify.classify_pdf(os.path.join(os.path.dirname(__file__), "data", "citation_table.pdf"))
print(f"classify citation_table: {pdf_class}")
check(pdf_class["pdf_type"] in ("native", "scanned", "hybrid"), "PyMuPDF decision layer runs in the image")

doc, recovered = pdf_to_text.convert(os.path.join(os.path.dirname(__file__), "data", "citation_table.pdf"))
md = doc.export_to_markdown()
print(f"citation_table: recovered={recovered}, {len(md)} chars")
check("Protein folding study part 25" in md, "citation table rows present in converted document")

chunks = chunker.chunk_document(doc)
check("Protein folding study part 25" in "\n".join(c["text"] for c in chunks), "table rows present in chunks")

doc, _ = pdf_to_text.convert(os.path.join(os.path.dirname(__file__), "data", "long_15_pages.pdf"))
md = doc.export_to_markdown()
pages = sorted({p.page_no for it, _ in doc.iterate_items() for p in (getattr(it, "prov", None) or [])})
print(f"long_15_pages: window={settings.PAGE_WINDOW}, pages seen {pages[:3]}...{pages[-3:]}, {len(md)} chars")
check(pages == list(range(1, 16)), "windowed conversion keeps all 15 pages in order")
check("Section 15" in md and "Section 1:" in md, "first and last sections present after joining windows")

chunks = chunker.chunk_document(long_document())
sizes = [c["token_count"] for c in chunks]
print(f"long document: {len(chunks)} chunks, sizes {sizes}")
check(max(sizes) <= settings.MAX_TOKENS, f"every chunk <= {settings.MAX_TOKENS} tokens")
check(all(c["overlap_tokens"] > 0 for c in chunks[1:]), "every chunk after the first has overlap")
print("SELF-TEST PASSED")
