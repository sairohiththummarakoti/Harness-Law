"""Read-only inventory protocol and a process-local atomic run claim for tests."""
from hashlib import sha256
from threading import Lock
from typing import Annotated, Literal, Protocol, Self

from pydantic import Field, model_validator

from .contract import Criterion, Digest, Frozen, Identity, Policy, Ref, Revision

SelectionStage = Literal["evidence_review", "assessment", "conflict_resolution", "claim_generation",
                         "drafting", "validation", "repair", "incremental_regeneration"]
PlanningStage = Literal["context", SelectionStage]


class InventoryMessage(Frozen):
    schemaVersion: Literal["context.v2"]
    runRef: Ref


class Snapshot(InventoryMessage):
    correlationId: Ref
    caseId: Identity
    revision: Revision
    requestRevision: Revision
    criterion: Criterion
    stage: PlanningStage
    folderId: Identity | None
    policy: Policy | None
    configDigest: Digest
    scopeRef: Ref
    snapshotRef: Ref
    manifestRef: Ref
    inventoryDigest: Digest
    count: Annotated[int, Field(ge=0, le=200)]


class InventoryItem(Frozen):
    sourceRef: Ref
    versionDigest: Digest
    kind: Literal["original"]
    state: Literal["available", "pending", "failed", "unreadable", "missing_derived"]
    classification: Literal["confirmed_association", "unclassified"]
    artifactRef: Ref | None
    artifactDigest: Digest | None

    @model_validator(mode="after")
    def check_receipt(self) -> Self:
        if (self.artifactRef is None) != (self.artifactDigest is None) or (
                (self.state == "available") != (self.artifactRef is not None)):
            raise ValueError("invalid_receipt")
        return self


class Page(Frozen):
    manifestRef: Ref
    offset: Annotated[int, Field(ge=0, lt=200)]
    items: Annotated[tuple[InventoryItem, ...], Field(min_length=1, max_length=25)]


class Binding(Frozen):
    """Authenticated run service result. The digest pins the entire private TS header."""
    internal_ref: Ref
    scope_ref: Ref
    digest: Digest

    @property
    def key(self) -> str:
        return sha256(f"run:{self.scope_ref}:{self.internal_ref}".encode()).hexdigest()

    @property
    def thread(self) -> str:
        return sha256(f"context.v2:{self.key}:{self.digest}".encode()).hexdigest()


class StaleSnapshot(Exception):
    """Portal adapter signal for evidence or case drift."""


class ManifestResolver(Protocol):
    async def resolve_run(self, run_ref: str) -> Binding:
        """Authorize the actor, returning a service-issued run identity and immutable scope."""
        ...

    async def read_page(self, run_ref: str, manifest_ref: str, offset: int) -> bytes:
        """Reauthorize and validate current fingerprints before returning this page."""
        ...


class Claims(Protocol):
    async def claim(self, binding: Binding) -> Literal["ACQUIRED", "CONFLICT", "IN_PROGRESS"]: ...
    async def release(self, binding: Binding) -> None: ...


class LocalClaims:
    """Share one instance across local invocations. No cross-process guarantees."""
    def __init__(self):
        self._lock = Lock()
        self._digests: dict[str, str] = {}
        self._running: set[str] = set()

    async def claim(self, binding: Binding) -> Literal["ACQUIRED", "CONFLICT", "IN_PROGRESS"]:
        with self._lock:
            if self._digests.setdefault(binding.key, binding.digest) != binding.digest:
                return "CONFLICT"
            if binding.key in self._running:
                return "IN_PROGRESS"
            self._running.add(binding.key)
            return "ACQUIRED"

    async def release(self, binding: Binding) -> None:
        with self._lock:
            self._running.discard(binding.key)
