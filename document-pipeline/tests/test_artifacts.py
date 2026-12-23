"""Producer serializers are real. Original/derived lineage and object versions are simulated."""
import asyncio
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import sys

import pytest
from docling_core.types.doc import BoundingBox, DocItemLabel, DoclingDocument, ProvenanceItem, Size

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("AWS_EC2_METADATA_DISABLED", "true")

import chunker
import evidence_paths as paths
import textract_pages
import worker
from test_pipeline import tokenizer, long_document
from context_management.artifacts import (ArtifactError, Artifacts, ArtifactStore, FixtureReader,
                                          OutputPin, Receipt, S3Reader, SourcePin)
from context_management.inventory import InventoryItem

OWNER = "d" * 64
BUCKET = "fixture-bucket"
SCOPE = "ref_" + "b" * 32
SNAPSHOT = "ref_" + "c" * 32


def upload(i):
    return f"users/{OWNER}/Evidence/files/{'e' * 64}/upload-{i:064x}-fixture.pdf"


def produce(doc, key):
    records = worker.chunk_records(chunker.chunk_document(doc, tokenizer()), paths.parse_upload_key(key), BUCKET, key)
    return {"document.txt": doc.export_to_markdown().encode(),
            "docling.json": json.dumps(doc.export_to_dict(), ensure_ascii=False).encode(),
            "chunks.jsonl": ("\n".join(json.dumps(c, ensure_ascii=False) for c in records) + "\n").encode()}


def simulated(i, bodies, variant="unknown", page_count=None, partial=False):
    key = upload(i)
    outputs = tuple(OutputPin(name=name, version="derived-v1", digest=sha256(data).hexdigest(), size=len(data))
                    for name, data in bodies.items())
    receipt = Receipt(bucket=BUCKET, key=key, original_version="original-v1", original_hash="a" * 64,
                      outputs=outputs, variant=variant, page_count=page_count, partial=partial)
    pin = SourcePin(scope_ref=SCOPE, snapshot_ref=SNAPSHOT, source_ref=f"ref_{i:032x}",
                    version_digest=f"{i:064x}", artifact_ref=f"ref_{1000+i:032x}", owner=OWNER,
                    bucket=BUCKET, key=key, object_id=f"upload-{i:064x}", version="original-v1",
                    content_hash="a" * 64, receipt=receipt)
    item = InventoryItem(sourceRef=pin.source_ref, versionDigest=pin.version_digest, kind="original",
                         state="available", classification="unclassified", artifactRef=pin.artifact_ref,
                         artifactDigest=receipt.digest)
    return pin, item


class Local:
    def __init__(self, tmp_path, bodies, **metadata):
        self.pin, self.item = simulated(1, bodies, **metadata)
        self.allowed = True
        objects = {}
        for name, data in bodies.items():
            path = tmp_path / name
            path.write_bytes(data)
            key = paths.derived_key(paths.parse_upload_key(self.pin.key), name)
            objects[BUCKET, key, "derived-v1"] = path
        self.reader = FixtureReader(objects)
        self.adapter = Artifacts(ArtifactStore(self.resolve, self.reader), SCOPE, SNAPSHOT,
                                 (self.item,), self.check)

    async def resolve(self, scope, snapshot, ref):
        assert (scope, snapshot, ref) == (SCOPE, SNAPSHOT, self.item.sourceRef)
        return self.pin

    async def check(self):
        if not self.allowed:
            raise PermissionError("private credential")

    def load(self):
        return asyncio.run(self.adapter.load_reference(self.item.sourceRef))


def native(page=1):
    doc = DoclingDocument(name="test")
    doc.add_page(page_no=page, size=Size(width=600, height=800))
    doc.add_text(label=DocItemLabel.TEXT, text="Café 文 – native",
                 prov=ProvenanceItem(page_no=page, bbox=BoundingBox(l=0, t=0, r=1, b=1), charspan=(0, 4)))
    return doc


def scanned(page):
    # Real page_document with a synthetic Textract response, no service call.
    return textract_pages.page_document({"Blocks": [
        {"Id": "1", "BlockType": "LAYOUT_TEXT", "Relationships": [{"Type": "CHILD", "Ids": ["2"]}],
         "Geometry": {"BoundingBox": {"Left": .1, "Top": .2, "Width": .5, "Height": .1}}},
        {"Id": "2", "BlockType": "LINE", "Text": "scanned Ω"}]}, page, 600, 800)


@pytest.mark.parametrize("variant", ["native", "scanned", "hybrid"])
def test_producer_round_trip(tmp_path, variant):
    doc = native() if variant == "native" else scanned(1)
    if variant == "hybrid":
        doc = DoclingDocument.concatenate([native(), scanned(2)])
    local = Local(tmp_path, produce(doc, upload(1)), variant=variant, page_count=len(doc.pages))
    result = local.load()
    assert result.variant == variant and result.extraction == "located"
    assert result.representation == "docling" and len(result.units) == len(doc.pages)
    assert result.chunks and result.units[0].locations[0].raw_page == 1
    if variant != "scanned":
        assert "Café 文" in result.units[0].text and result.units[0].locations[0].charspan == (0, 4)
    if variant != "native":
        assert result.units[-1].locations[0].bbox == (60, 160, 360, 240, "TOPLEFT")
        assert "Ω" in result.units[-1].text
    assert asyncio.run(local.adapter.list_inventory()) == (local.item,)
    assert asyncio.run(local.adapter.get_passage(local.item.sourceRef, 0)) == result.units[0]
    assert asyncio.run(local.adapter.expand_parent(local.item.sourceRef, 0)) == result.units


def test_partial_and_file_precision(tmp_path):
    out = Local(tmp_path, produce(native(2), upload(1)), page_count=3).load()
    assert out.extraction == "partial" and out.gaps == (1, 3)
    assert out.units[0].locations[0].page == 2
    plain = Local(tmp_path, {"document.txt": "one Ω".encode()}).load()
    assert plain.extraction == "file_only" and plain.units[0].locations == () and plain.variant == "unknown"


def test_producer_tables_overlap_and_identical_replay(tmp_path):
    bodies = produce(long_document(), upload(1))
    bodies["chunks.jsonl"] += bodies["chunks.jsonl"].splitlines()[0] + b"\n"
    result = Local(tmp_path, bodies).load()
    assert "Journal" in result.units[-1].headers
    assert result.units[-1].cells[0].column_header
    assert result.units[-1].cells[0].columns == (0, 1)
    assert len(result.chunks) == len(bodies["chunks.jsonl"].splitlines()) - 1
    assert result.chunks[1].overlap_tokens > 0
    assert len(Local(tmp_path, {"chunks.jsonl": bodies["chunks.jsonl"]}).load().units) == len(result.chunks)
    row = json.loads(bodies["chunks.jsonl"].splitlines()[0])
    row["text"] = "conflicting replay"
    bodies["chunks.jsonl"] += json.dumps(row).encode()
    with pytest.raises(ArtifactError, match="MALFORMED"):
        Local(tmp_path, bodies).load()


def test_suspended_consumer_cannot_read_after_revocation(tmp_path):
    doc = DoclingDocument.concatenate([native(), scanned(2)])
    local = Local(tmp_path, produce(doc, upload(1)))

    async def read():
        stream = local.adapter.iter_units(local.item.sourceRef)
        assert "Café" in (await anext(stream)).text
        local.allowed = False
        with pytest.raises(ArtifactError, match="^DENIED$"):
            await anext(stream)
    asyncio.run(read())


@pytest.mark.parametrize("fault,reason", [
    ("owner", "DENIED"), ("path", "DENIED"), ("version", "STALE"), ("missing_pin", "UNVERIFIABLE"),
    ("missing", "MISSING"), ("changed", "STALE"), ("denied", "DENIED"), ("during", "STALE"),
    ("foreign_chunk", "MALFORMED"), ("broken", "MALFORMED"), ("unlisted", "DENIED"),
])
def test_no_unverified_text(tmp_path, fault, reason):
    bodies = produce(native(), upload(1))
    if fault == "foreign_chunk":
        bodies["chunks.jsonl"] = bodies["chunks.jsonl"].replace(OWNER.encode(), b"f" * 64)
    if fault == "broken":
        bodies["docling.json"] = b"not-json"
    local = Local(tmp_path, bodies)
    updates = {"owner": {"owner": "f" * 64}, "path": {"key": "derived/../fake"},
               "version": {"version": "original-v2"}, "missing_pin": {"receipt": None}}
    local.pin = local.pin.model_copy(update=updates.get(fault, {}))
    if fault == "missing":
        (tmp_path / "docling.json").unlink()
    if fault == "changed":
        (tmp_path / "document.txt").write_bytes(b"stale secret")
    if fault == "denied":
        local.allowed = False
    if fault == "during":
        read = local.reader.read

        async def mutate(*args):
            data = await read(*args)
            local.pin = local.pin.model_copy(update={"version": "original-v2"})
            return data
        local.reader.read = mutate
    with pytest.raises(ArtifactError) as exc:
        if fault == "unlisted":
            asyncio.run(local.adapter.load_reference(SCOPE))
        else:
            local.load()
    assert str(exc.value) == reason and exc.value.__context__ is None


def test_s3_client_version_is_required(tmp_path):
    local = Local(tmp_path, {"document.txt": b"synthetic"})
    class Client:
        def get_object(self, **kwargs):
            assert kwargs["VersionId"] == "derived-v1"
            return {"VersionId": "later", "ContentLength": 9, "Body": io.BytesIO(b"synthetic")}
    adapter = Artifacts(ArtifactStore(local.resolve, S3Reader(Client())), SCOPE, SNAPSHOT,
                        (local.item,), local.check)
    with pytest.raises(ArtifactError, match="STALE"):
        asyncio.run(adapter.load_reference(local.item.sourceRef))
