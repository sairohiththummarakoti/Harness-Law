"""Strict, immutable portal resolver contract. Only Message crosses the queue."""
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

VERSION = "context.v1"
Ref = Annotated[str, StringConstraints(pattern=r"^ref_[0-9a-f]{32}$")]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Identity = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.:-]{1,150}$")]
Upload = Annotated[str, StringConstraints(pattern=r"^upload-[0-9a-f]{64}$")]


def _label(value: str) -> str:
    if value == "null" or " " in value or len(value.encode("utf-16-le")) > 256:
        raise ValueError("invalid_label")
    return value


Label = Annotated[str, StringConstraints(pattern=r"^[^\x00-\x1f\x7f]+$", max_length=128), AfterValidator(_label)]
Revision = Annotated[int, Field(ge=1, le=2147483647)]
Criterion = Annotated[str, StringConstraints(pattern=r"^C(0[1-9]|10)$")]


class Frozen(BaseModel):
    model_config = ConfigDict(strict=True, frozen=True, extra="forbid", hide_input_in_errors=True)


class Message(Frozen):
    schemaVersion: Literal["context.v1"]
    runRef: Ref


class SourceLocator(Frozen):
    chunkId: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}::[0-9]{4,10}$")] | None
    page: Annotated[int, Field(ge=1, le=10000)] | None


class Artifact(Frozen):
    artifactRef: Ref
    digest: Digest
    objectId: Upload
    storageVersion: Label
    locator: SourceLocator | None


class Source(Frozen):
    caseId: Identity
    id: Upload
    version: Revision
    objectId: Upload
    storageVersion: Label
    contentHash: Digest
    derived: Artifact | None

    @model_validator(mode="after")
    def same_original(self) -> Self:
        artifact = self.derived
        if artifact:
            chunk = artifact.locator and artifact.locator.chunkId
            if (artifact.objectId != self.objectId or artifact.storageVersion != self.storageVersion
                    or (chunk and chunk.split("::")[0] != self.objectId.removeprefix("upload-"))):
                raise ValueError("inconsistent_binding")
        return self


class Selection(Frozen):
    caseId: Identity
    revision: Revision
    folderId: Identity | None
    manifestRef: Ref


class Policy(Frozen):
    policyRef: Ref
    version: Label


class ContextRequest(Message):
    correlationId: Ref
    snapshotRef: Ref
    scopeRef: Ref
    caseId: Identity
    revision: Revision
    requestRevision: Revision
    criterion: Criterion
    stage: Literal["context"]
    selection: Selection
    source: Source
    policy: Policy | None
    configDigest: Digest

    @model_validator(mode="after")
    def same_snapshot(self) -> Self:
        if (self.selection.caseId != self.caseId or self.source.caseId != self.caseId
                or self.selection.revision != self.revision):
            raise ValueError("inconsistent_binding")
        return self
