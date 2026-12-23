"""Scoped, version-only reads. The private lineage receipt is a prerequisite, not worker output."""
import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
import re
from typing import Annotated, Literal, Protocol

from pydantic import Field

import evidence_paths
from .contract import Digest, Frozen, Ref
from .inventory import InventoryItem, StaleSnapshot
from .units import Document, Unit, decode_outputs

MAX_BYTES = 32 * 1024 * 1024


class OutputPin(Frozen):
    name: Literal["document.txt", "docling.json", "chunks.jsonl"]
    version: str
    digest: Digest
    size: Annotated[int, Field(ge=1, le=MAX_BYTES)]


class Receipt(Frozen):
    bucket: str
    key: str
    original_version: str
    original_hash: Digest
    outputs: tuple[OutputPin, ...]
    page_count: Annotated[int, Field(ge=1, le=10000)] | None = None
    variant: Literal["native", "scanned", "hybrid", "unknown"] = "unknown"
    partial: bool = False

    @property
    def digest(self) -> str:
        return sha256(self.model_dump_json().encode()).hexdigest()


class SourcePin(Frozen):
    """From a live, trusted catalog join. Never take these fields from a queue."""
    scope_ref: Ref
    snapshot_ref: Ref
    source_ref: Ref
    version_digest: Digest
    artifact_ref: Ref
    owner: Digest
    bucket: str
    key: str
    object_id: str
    version: str
    content_hash: Digest
    receipt: Receipt | None


class Reader(Protocol):
    async def read(self, bucket: str, key: str, pin: OutputPin) -> bytes: ...


@dataclass(frozen=True)
class ArtifactStore:
    # Resolver must check the actor, live case, tombstone, current attachment and catalog receipt.
    resolve: Callable[[str, str, str], Awaitable[SourcePin | None]]
    reader: Reader


class FixtureReader:
    """Local binary objects keyed by the exact (bucket, key, VersionId) tuple."""
    def __init__(self, paths: dict[tuple[str, str, str], Path]):
        self.paths = dict(paths)

    async def read(self, bucket, key, pin):
        path = self.paths.get((bucket, key, pin.version))
        if path is None:
            raise FileNotFoundError
        with path.open("rb") as stream:
            return stream.read(pin.size + 1)


class S3Reader:
    """Inject the existing worker's S3 client. No SDK import or default session."""
    def __init__(self, client):
        self.client = client

    async def read(self, bucket, key, pin):
        def fetch():
            result = self.client.get_object(Bucket=bucket, Key=key, VersionId=pin.version)
            stream = result["Body"]
            try:
                if result.get("VersionId") != pin.version or result.get("ContentLength") != pin.size:
                    raise StaleSnapshot
                return stream.read(pin.size + 1)
            finally:
                stream.close()
        return await asyncio.to_thread(fetch)


class ArtifactError(Exception):
    """Only fixed reason codes leave the private adapter."""


def validate_pin(pin: SourcePin, item: InventoryItem, scope: str, snapshot: str):
    if pin.scope_ref != scope or pin.snapshot_ref != snapshot or pin.source_ref != item.sourceRef:
        raise PermissionError
    if pin.version_digest != item.versionDigest or pin.artifact_ref != item.artifactRef:
        raise StaleSnapshot
    info = evidence_paths.parse_upload_key(pin.key)
    if (not info or info["user_id"] != pin.owner or info["upload_id"] != pin.object_id
            or not re.fullmatch("[0-9a-f]{64}", info["file_id"])
            or not re.fullmatch("[0-9a-f]{64}", info["folder_id"])
            or any(not re.fullmatch("[A-Za-z0-9_.-]+", part) or part in (".", "..")
                   for part in pin.key.split("/"))):
        raise PermissionError
    receipt = pin.receipt
    if (not receipt or not receipt.outputs or not pin.version or pin.version == "null"
            or any(not p.version or p.version == "null" for p in receipt.outputs)):
        raise ArtifactError("UNVERIFIABLE")
    if (receipt.digest != item.artifactDigest or receipt.bucket != pin.bucket or receipt.key != pin.key
            or receipt.original_version != pin.version or receipt.original_hash != pin.content_hash):
        raise StaleSnapshot
    if len({p.name for p in receipt.outputs}) != len(receipt.outputs):
        raise ArtifactError("MALFORMED")
    if sum(p.size for p in receipt.outputs) > MAX_BYTES:
        raise ArtifactError("TOO_LARGE")
    return info


class Artifacts:
    """Invocation-local, immutable inventory. No permission or passage cache."""
    def __init__(self, store: ArtifactStore | None, scope: str, snapshot: str,
                 items: tuple[InventoryItem, ...], check: Callable[[], Awaitable[None]]):
        self.store, self.scope, self.snapshot = store, scope, snapshot
        self._items = {item.sourceRef: item for item in items}
        self.check = check

    async def list_inventory(self) -> tuple[InventoryItem, ...]:
        await self.check()
        return tuple(self._items.values())

    async def _resolve(self, ref: str):
        await self.check()
        item = self._items.get(ref)
        if not item:
            raise PermissionError
        if item.state != "available":
            raise ArtifactError(item.state.upper())
        if not self.store:
            raise ArtifactError("UNVERIFIABLE")
        pin = await self.store.resolve(self.scope, self.snapshot, ref)
        if not pin:
            raise ArtifactError("UNVERIFIABLE")
        info = validate_pin(pin, item, self.scope, self.snapshot)
        return pin, info

    async def measure(self, ref: str) -> int:
        try:
            pin, _ = await self._resolve(ref)
            return sum(p.size for p in pin.receipt.outputs)
        except (PermissionError, StaleSnapshot):
            raise
        except Exception:
            # Unknown work gets its own partition. Inspection rechecks and reports the actual issue.
            return MAX_BYTES

    async def _load(self, ref: str) -> Document:
        pin, info = await self._resolve(ref)
        bodies = {}
        for output in pin.receipt.outputs:
            key = evidence_paths.derived_key(info, output.name)
            if (await self._resolve(ref))[0] != pin:
                raise StaleSnapshot
            data = await self.store.reader.read(pin.bucket, key, output)
            if len(data) != output.size or sha256(data).hexdigest() != output.digest:
                raise StaleSnapshot
            bodies[output.name] = data
        if (await self._resolve(ref))[0] != pin:
            raise StaleSnapshot
        document = decode_outputs(ref, pin.receipt, info, bodies)
        if (await self._resolve(ref))[0] != pin:
            raise StaleSnapshot
        return document

    async def _safe_read(self, operation, ref):
        for attempt in range(2):
            try:
                return await operation(ref)
            except PermissionError:
                code = "DENIED"
            except StaleSnapshot:
                code = "STALE"
            except FileNotFoundError:
                code = "MISSING"
            except (TimeoutError, ConnectionError):
                if not attempt:
                    continue
                code = "TRANSIENT"
            except ArtifactError as error:
                code = str(error) if str(error) in {
                    "UNVERIFIABLE", "MALFORMED", "TOO_LARGE", "PENDING", "FAILED",
                    "UNREADABLE", "MISSING_DERIVED"} else "FAILED"
            except (ValueError, KeyError, TypeError, IndexError):
                code = "MALFORMED"
            except Exception:
                code = "FAILED"
            raise ArtifactError(code)

    async def load_reference(self, ref: str) -> Document:
        return await self._safe_read(self._load, ref)

    async def original_digest(self, ref: str) -> str:
        """Exact original byte identity, never inferred from overlapping extracted text."""
        pin, _ = await self._safe_read(self._resolve, ref)
        return pin.content_hash

    async def receipt_digest(self, ref: str) -> str:
        pin, _ = await self._safe_read(self._resolve, ref)
        return pin.receipt.digest

    async def iter_units(self, ref: str):
        document = await self.load_reference(ref)
        for unit in document.units:
            # A suspended consumer can resume after revocation or replacement.
            await self._safe_read(self._resolve, ref)
            yield unit

    async def get_passage(self, ref: str, index: int) -> Unit:
        document = await self.load_reference(ref)
        if type(index) is not int or not 0 <= index < len(document.units):
            raise ArtifactError("MISSING")
        return document.units[index]

    async def expand_parent(self, ref: str, index: int) -> tuple[Unit, ...]:
        document = await self.load_reference(ref)
        if type(index) is not int or not 0 <= index < len(document.units):
            raise ArtifactError("MISSING")
        parent = document.units[index].parent
        return tuple(unit for unit in document.units if unit.parent == parent)
