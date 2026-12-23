"""Decode worker.process outputs in memory. Never sum multiple views of one upload."""
from dataclasses import dataclass
import json
import math

import evidence_paths


@dataclass(frozen=True)
class Location:
    raw_page: int
    page: int
    bbox: tuple | None = None
    charspan: tuple[int, int] | None = None


@dataclass(frozen=True)
class Cell:
    text: str
    rows: tuple[int, int]
    columns: tuple[int, int]
    column_header: bool
    row_header: bool
    bbox: tuple | None


@dataclass(frozen=True)
class Unit:
    text: str
    parent: str
    locations: tuple[Location, ...] = ()
    headers: tuple[str, ...] = ()
    upstream_id: str | None = None
    overlap_tokens: int = 0
    cells: tuple[Cell, ...] = ()


@dataclass(frozen=True)
class Document:
    source_ref: str
    units: tuple[Unit, ...]
    representation: str
    variant: str
    extraction: str
    gaps: tuple[int, ...]
    chunks: tuple[Unit, ...]


def require(condition):
    if not condition:
        raise ValueError("malformed")


def unique(pairs):
    fields = dict(pairs)
    require(len(fields) == len(pairs))
    return fields


def coordinates(box):
    bbox = tuple(box[k] for k in ("l", "t", "r", "b", "coord_origin"))
    require(all(type(x) in (float, int) and math.isfinite(x) for x in bbox[:4]))
    require(bbox[4] in ("TOPLEFT", "BOTTOMLEFT"))
    return bbox


def location(page, prov=None):
    # Both Docling and worker.chunk_records use one-based pages.
    require(type(page) is int and 1 <= page <= 10000)
    bbox = span = None
    if prov:
        if "bbox" in prov:
            bbox = coordinates(prov["bbox"])
        if "charspan" in prov:
            span = tuple(prov["charspan"])
            require(len(span) == 2 and all(type(i) is int for i in span) and 0 <= span[0] <= span[1])
    return Location(page, page, bbox, span)


def structured(body):
    doc = json.loads(body, object_pairs_hook=unique)
    require(doc["schema_name"] == "DoclingDocument")
    declared = {location(page["page_no"]).page for page in doc["pages"].values()}
    seen = set()
    units = []
    todo = list(reversed(doc["body"]["children"]))
    while todo:
        ref = todo.pop()["$ref"]
        prefix, collection, index = ref.split("/")
        require(prefix == "#" and index.isdecimal() and ref not in seen)
        seen.add(ref)
        block = doc[collection][int(index)]
        require(block["self_ref"] == ref)
        todo.extend(reversed(block["children"]))
        headers, cells = [], []
        if collection == "tables":
            rows = {}
            for cell in block["data"]["table_cells"]:
                cells.append(Cell(cell["text"], (cell["start_row_offset_idx"], cell["end_row_offset_idx"]),
                                  (cell["start_col_offset_idx"], cell["end_col_offset_idx"]),
                                  cell["column_header"], cell["row_header"],
                                  coordinates(cell["bbox"]) if cell.get("bbox") else None))
                rows.setdefault(cell["start_row_offset_idx"], []).append(cell["text"])
                if cell.get("column_header") or cell.get("row_header"):
                    headers.append(cell["text"])
            text = "\n".join("\t".join(rows[n]) for n in sorted(rows))
        elif collection == "texts":
            text = block["text"]
        else:
            continue
        require(isinstance(text, str))
        if text.strip():
            positions = tuple(location(p["page_no"], p) for p in block["prov"])
            units.append(Unit(text, block["parent"]["$ref"], positions, tuple(headers), ref, cells=tuple(cells)))
    return tuple(units), declared


def chunk_views(body, info, receipt):
    rows = {}
    total = None
    for line in body.decode("utf-8").split("\n"):
        if not line.strip():
            continue
        row = json.loads(line, object_pairs_hook=unique)
        i, count = row["chunk_index"], row["total_chunks"]
        require(type(i) is int and type(count) is int and 0 <= i < count)
        require(total is None or total == count)
        total = count
        require(all(row[k] == info[k] for k in ("user_id", "case", "folder_id", "file_id", "file_name")))
        require(row["doc_id"] == info["file_id"] and row["chunk_id"] == f"{info['file_id']}::{i:04d}")
        require(row["source_key"] == receipt.key and row["source_pdf"] == f"s3://{receipt.bucket}/{receipt.key}")
        require(row["source_json"] == f"s3://{receipt.bucket}/{evidence_paths.derived_key(info, 'docling.json')}")
        require(i not in rows or row == rows[i])
        rows[i] = row
    require(total == len(rows))
    result = []
    for i in range(total):
        row = rows[i]
        overlap = row["overlap_tokens"]
        require(type(overlap) is int and type(row["token_count"]) is int
                and 0 <= overlap <= row["token_count"] and (i > 0 or not overlap))
        require(isinstance(row["text"], str) and row["text"].strip())
        require(isinstance(row["pages"], list) and isinstance(row["headings"], list)
                and all(isinstance(h, str) for h in row["headings"]))
        positions = tuple(location(p) for p in row["pages"])
        result.append(Unit(row["text"], "#/body", positions, tuple(row["headings"]),
                           row["chunk_id"], overlap))
    return tuple(result)


def decode_outputs(ref, receipt, info, bodies):
    declared = set()
    markdown = bodies.get("document.txt", b"").decode("utf-8")
    if "document.txt" in bodies:
        require(markdown.strip())
    chunks = chunk_views(bodies["chunks.jsonl"], info, receipt) if "chunks.jsonl" in bodies else ()
    if "docling.json" in bodies:
        units, declared = structured(bodies["docling.json"])
        representation = "docling"
    elif markdown:
        units = (Unit(markdown, "#/body"),)
        representation = "markdown"
    else:
        # Overlap pages refer to the current body only. Never attribute the prefix to them.
        units = tuple(Unit(c.text, c.parent, () if c.overlap_tokens else c.locations,
                           c.headers, c.upstream_id, c.overlap_tokens) for c in chunks)
        representation = "chunks"
    require(units)
    pages = {loc.page for u in units for loc in u.locations}
    expected = receipt.page_count
    if expected:
        require(max(declared, default=0) <= expected)
        require(all(loc.page <= expected for u in (*units, *chunks) for loc in u.locations))
    gaps = tuple(sorted(set(range(1, (expected or max(pages | declared, default=0)) + 1)) - pages))
    if receipt.partial or gaps:
        extraction = "partial"
    elif not pages:
        extraction = "file_only"
    elif expected is None or any(not u.locations for u in units):
        extraction = "uncertain"
    else:
        extraction = "located"
    return Document(ref, units, representation, receipt.variant, extraction, gaps, chunks)
