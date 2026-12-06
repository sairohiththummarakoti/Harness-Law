"""Unit tests that run without Docling's ML models or AWS.

    pip install "docling-core[chunking-openai]" pdfplumber pytest
    pytest tests/

They use a simple word-level tokenizer so they run offline. The build-time
self-test (tests/selftest_build.py) checks the same logic with the real tokenizer.
"""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from docling_core.transforms.chunker.tokenizer.base import BaseTokenizer  # noqa: E402
from docling_core.types.doc import DocItemLabel, DoclingDocument, TableCell, TableData  # noqa: E402

import chunker  # noqa: E402
import recovery  # noqa: E402
import settings  # noqa: E402
import windows  # noqa: E402

DATA = os.path.join(os.path.dirname(__file__), "data")
PIECE = re.compile(r"\s+|\w+|[^\w\s]")


class _WordEncoding:
    """Reversible stand-in for tiktoken: words, spaces and punctuation are tokens."""
    def __init__(self):
        self.vocab, self.inv = {}, []

    def encode(self, text, disallowed_special=()):
        ids = []
        for piece in PIECE.findall(text):
            if piece not in self.vocab:
                self.vocab[piece] = len(self.inv)
                self.inv.append(piece)
            ids.append(self.vocab[piece])
        return ids

    def decode(self, ids):
        return "".join(self.inv[i] for i in ids)


class WordTokenizer(BaseTokenizer):
    max_tokens: int
    model_config = {"arbitrary_types_allowed": True}
    enc: object = None

    def model_post_init(self, _):
        self.enc = _WordEncoding()

    def count_tokens(self, text):
        return len(self.enc.encode(text))

    def get_max_tokens(self):
        return self.max_tokens

    def get_tokenizer(self):
        return self.enc


def tokenizer():
    return WordTokenizer(max_tokens=settings.MAX_TOKENS - settings.OVERLAP_TOKENS - chunker.SAFETY)


def sentence(i):
    return (f"Sentence {i} describes the applicant's original contribution, the journal "
            f"that published it and the independent evidence supporting the claim.")


def long_document():
    doc = DoclingDocument(name="long")
    doc.add_heading("Evidence Summary", level=1)
    for s in range(1, 9):
        doc.add_heading(f"Section {s}", level=2)
        for p in range(4):
            doc.add_text(label=DocItemLabel.TEXT,
                         text=" ".join(sentence(f"{s}.{p}.{k}") for k in range(6)))
    rows = [["#", "Title", "Journal", "Citations"]] + [[str(i), f"Paper {i}", f"Journal {i % 5}", str(i * 7)] for i in range(1, 121)]
    cells = [TableCell(text=v, start_row_offset_idx=r, end_row_offset_idx=r + 1,
                       start_col_offset_idx=c, end_col_offset_idx=c + 1, column_header=(r == 0))
             for r, row in enumerate(rows) for c, v in enumerate(row)]
    doc.add_heading("Publication table", level=2)
    doc.add_table(data=TableData(num_rows=len(rows), num_cols=4, table_cells=cells))
    return doc


def test_chunks_respect_token_limit_and_overlap():
    chunks = chunker.chunk_document(long_document(), tokenizer())
    sizes = [c["token_count"] for c in chunks]
    assert len(chunks) > 5
    assert max(sizes) <= settings.MAX_TOKENS
    assert chunks[0]["overlap_tokens"] == 0
    assert all(c["overlap_tokens"] > 0 for c in chunks[1:])
    for prev, cur in zip(chunks, chunks[1:]):
        first_line = cur["text"].split("\n\n")[0][:80]
        assert first_line in prev["text"], "overlap must come from the previous chunk"


def test_no_text_is_lost():
    chunks = chunker.chunk_document(long_document(), tokenizer())
    joined = "\n".join(c["text"] for c in chunks)
    for s in range(1, 9):
        for p in range(4):
            for k in range(6):
                assert f"Sentence {s}.{p}.{k} " in joined
    for i in range(1, 121):
        assert f"Paper {i}" in joined


def test_table_chunks_keep_header_and_headings():
    chunks = chunker.chunk_document(long_document(), tokenizer())
    table_chunks = [c for c in chunks if c["has_table"]]
    assert len(table_chunks) >= 2
    assert all("Journal" in c["text"] and "Citations" in c["text"] for c in table_chunks)
    assert all("Publication table" in c["headings"] for c in table_chunks)


def test_recovery_adds_table_rows_to_document():
    pdf = os.path.join(DATA, "citation_table.pdf")
    doc = DoclingDocument(name="citation")
    doc.add_heading("Citation Report", level=1)          # what Docling kept on Lambda
    doc.add_text(label=DocItemLabel.TEXT, text="Totals: 25 articles, h-index 18.")
    assert recovery.needs_recovery(doc, pdf, settings.RECOVERY_RATIO)

    recovery.append_recovered_content(doc, pdf)
    md = doc.export_to_markdown()
    assert "Recovered from PDF structure" in md
    assert "Protein folding study part 25" in md
    assert not recovery.needs_recovery(doc, pdf, settings.RECOVERY_RATIO)

    chunks = chunker.chunk_document(doc, tokenizer())
    assert any(c["has_table"] for c in chunks)
    assert "Protein folding study part 25" in "\n".join(c["text"] for c in chunks)


def test_document_survives_json_round_trip():
    doc = long_document()
    again = DoclingDocument.model_validate_json(doc.model_dump_json())
    a = [c["text"] for c in chunker.chunk_document(doc, tokenizer())]
    b = [c["text"] for c in chunker.chunk_document(again, tokenizer())]
    assert a == b


def test_page_windows():
    assert windows.page_windows(3, 5) == [(1, 3)]
    assert windows.page_windows(12, 5) == [(1, 5), (6, 10), (11, 12)]
    assert windows.page_windows(12, 0) == [(1, 12)]


def test_convert_in_windows_joins_parts_in_order(monkeypatch):
    from docling_core.types.doc import BoundingBox, ProvenanceItem, Size
    calls = []

    def fake_convert(path, page_range):
        calls.append(page_range)
        d = DoclingDocument(name="paper")
        for p in range(page_range[0], page_range[1] + 1):
            d.add_page(page_no=p, size=Size(width=600, height=800))
            d.add_text(label=DocItemLabel.TEXT, text=f"Text from page {p}",
                       prov=ProvenanceItem(page_no=p, bbox=BoundingBox(l=0, t=0, r=1, b=1), charspan=(0, 4)))
        return d

    monkeypatch.setattr(windows, "page_count", lambda path: 12)
    doc = windows.convert_in_windows(fake_convert, "paper.pdf", 5)
    assert calls == [(1, 5), (6, 10), (11, 12)]
    md = doc.export_to_markdown()
    assert [md.index(f"Text from page {p}") for p in range(1, 13)] == sorted(md.index(f"Text from page {p}") for p in range(1, 13))
    pages = [it.prov[0].page_no for it, _ in doc.iterate_items() if getattr(it, "prov", None)]
    assert pages == list(range(1, 13))
