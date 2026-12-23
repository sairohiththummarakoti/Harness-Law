"""Scoped ports for selection. Only trusted server adapters construct these projections."""
from dataclasses import dataclass, field
from typing import Annotated, Literal, Protocol, Self

from pydantic import Field, model_validator

from .artifacts import ArtifactError, Artifacts
from .cache import ScopedCache
from .contract import Criterion, Digest, Frozen, Policy, Ref
from .inventory import SelectionStage, Snapshot, StaleSnapshot
from .selection import (Batch, Config, Descriptor, Obligation, Ordinal, Preview, Profile, ProfileField,
                        RecordKind, Rule, Traits, fingerprint, handle, passage)


class Release(Frozen):
    pin: Policy
    criterion: Criterion
    stage: SelectionStage
    digest: Digest


class ApprovedPolicy(Protocol):
    async def resolve(self, snapshot: Snapshot) -> Release | None:
        """Resolve only approved immutable releases for this exact assignment."""
        ...


class CompactField(Frozen):
    name: ProfileField
    value: Annotated[str, Field(min_length=1, max_length=512)]


class Record(Frozen):
    ref: Ref
    version: Digest
    digest: Digest
    kind: RecordKind
    origin: Literal["review", "claims", "extraction", "workspace", "prediction", "tool"]
    source: Ref | None = None
    source_version: Digest | None = None
    traits: Traits = Traits()

    @model_validator(mode="after")
    def validate_origin(self) -> Self:
        expected = {"verified_fact": "review", "approved_claim": "claims",
                    "extracted_fact": "extraction", "candidate_classification": "prediction",
                    "untrusted_tool_output": "tool"}.get(self.kind, "workspace")
        if self.origin != expected or (self.source is None) != (self.source_version is None):
            raise ValueError("invalid_origin")
        return self


class Target(Frozen):
    ordinal: Ordinal
    traits: Traits = Traits()
    expand: Literal["parent", "page"] | None = None


class Hints(Frozen):
    source: Ref
    version: Digest
    confirmed: tuple[Criterion, ...]
    targets: tuple[Target, ...] = ()


class Projection(Frozen):
    request_digest: Digest
    profile_version: Digest | None = None
    reviewer_version: Digest | None = None
    external_digest: Digest | None = None
    fields: tuple[CompactField, ...] = ()
    records: tuple[Record, ...] = ()
    hints: tuple[Hints, ...] = ()


class Inputs(Protocol):
    async def read(self, snapshot: Snapshot, profile: Profile, rule: Rule) -> Projection:
        """Reauthorize and project pinned fields, stage records and all mandatory exceptions."""
        ...


class Selections(Protocol):
    """Implementations must authorize the live snapshot on both operations."""
    async def put_if_identical(self, snapshot: Snapshot, ref: str, value: Batch | Preview) -> None: ...
    async def read(self, snapshot: Snapshot, ref: str) -> Batch | Preview: ...


@dataclass(frozen=True)
class SelectionServices:
    inputs: Inputs
    policy: ApprovedPolicy
    store: Selections
    config: Config = Config()
    cache: ScopedCache = field(default_factory=ScopedCache, compare=False, repr=False)


class MissingPolicy(Exception):
    pass


async def legal(job: Snapshot, service: SelectionServices, rule: Rule) -> Descriptor | None:
    if not rule.policy:
        return None
    if not job.policy:
        raise MissingPolicy
    try:
        release = Release.model_validate(await service.policy.resolve(job))
    except (PermissionError, StaleSnapshot):
        raise
    except Exception:
        raise MissingPolicy from None
    if (release.pin, release.criterion, release.stage) != (job.policy, job.criterion, job.stage):
        raise MissingPolicy
    return Descriptor(item_ref=release.pin.policyRef, version=fingerprint(release.pin),
                      content_digest=release.digest, kind="approved_policy")


def expanded(units, target):
    unit = units[target.ordinal]
    if target.expand == "parent":
        return [i for i, u in enumerate(units) if u.parent == unit.parent]
    if target.expand == "page":
        pages = {loc.page for loc in unit.locations}
        return [i for i, u in enumerate(units) if any(loc.page in pages for loc in u.locations)]
    return []


async def project(job: Snapshot, request: str, service: SelectionServices) -> Projection:
    profile, rule = service.config.resolve(job.criterion, job.stage)
    data = Projection.model_validate(await service.inputs.read(job, profile, rule))
    if data.request_digest != request:
        raise StaleSnapshot
    return data


async def collect(job: Snapshot, request: str, service: SelectionServices, artifacts: Artifacts,
                  survey_digest: str, policy: Descriptor | None, unavailable: set[str], data: Projection) -> Batch:
    profile, rule = service.config.resolve(job.criterion, job.stage)
    inventory = {i.sourceRef: i for i in await artifacts.list_inventory()}
    if data.request_digest != request or len(inventory) != job.count:
        raise StaleSnapshot
    candidates = [
        Descriptor(item_ref=handle("control", request), version=request, content_digest=request, kind="control"),
        Descriptor(item_ref=job.manifestRef, version=job.inventoryDigest,
                   content_digest=survey_digest, kind="inventory"),
    ]
    if policy:
        candidates.append(policy)
    for field in data.fields:
        if field.name not in profile.fields:
            raise PermissionError
        candidates.append(Descriptor(item_ref=handle(job.snapshotRef, field.name), version=request,
                                     content_digest=fingerprint(field), profile_field=field.name, kind="profile"))
    hints = {h.source: h for h in data.hints}
    if len(hints) != len(data.hints) or not hints.keys() <= inventory.keys():
        raise StaleSnapshot
    adverse = set()
    for record in data.records:
        if record.source:
            entry = inventory.get(record.source)
            if not entry or entry.versionDigest != record.source_version:
                raise StaleSnapshot
            if record.traits.adverse and record.kind not in ("candidate_classification", "untrusted_tool_output"):
                adverse.add(record.source)
            if entry.classification != "confirmed_association":
                continue
        candidates.append(Descriptor(item_ref=handle("record", record.ref, record.version),
                                     record_ref=record.ref, kind=record.kind, version=record.version,
                                     content_digest=record.digest, source_ref=record.source,
                                     source_version=record.source_version, traits=record.traits))
    coverage, originals = [], {}
    for ref, entry in inventory.items():
        version = entry.versionDigest
        hint = hints.get(ref)
        assigned = entry.classification == "confirmed_association"
        if hint and (version != hint.version or assigned != (job.criterion in hint.confirmed)):
            raise StaleSnapshot
        targets = hint.targets if hint else ()
        if any(t.traits.adverse for t in targets):
            adverse.add(ref)

        def report(reason):
            coverage.append(Obligation(source_ref=ref, version=version, criterion=job.criterion, reason=reason))

        if not assigned:
            report("OTHER_CRITERION" if hint and hint.confirmed else "UNASSIGNED")
        if ref in unavailable:
            report("ADVERSE_UNAVAILABLE" if ref in adverse else "UNAVAILABLE")
            continue
        try:
            original = await artifacts.original_digest(ref)
            first = originals.setdefault(original, ref)
            if not assigned:
                continue
            # A target list narrows reads. Validation always checks the independent original.
            wanted = {}
            for target in targets:
                flags = target.traits
                if (rule.stage != "drafting" or flags.required or flags.adverse):
                    if target.ordinal in wanted and wanted[target.ordinal] != target:
                        raise ValueError("conflicting_target")
                    wanted[target.ordinal] = target
            if wanted or rule.stage != "drafting":
                doc = await artifacts.load_reference(ref)
                if not doc.units or any(i >= len(doc.units) for i in wanted):
                    raise ArtifactError("MISSING")
                if not targets or rule.stage == "validation":
                    for i in range(len(doc.units)):
                        wanted.setdefault(i, Target(ordinal=i))
                for target in list(wanted.values()):
                    for i in expanded(doc.units, target):
                        current = wanted.get(i, Target(ordinal=i))
                        wanted[i] = current.model_copy(update={
                            "traits": current.traits.model_copy(update={"required": True})})
                for i, target in sorted(wanted.items()):
                    candidates.append(passage(ref, version, i, doc.units[i], target.traits,
                                              first if first != ref else None))
                if doc.extraction == "partial":
                    raise ArtifactError("PARTIAL")
            report("REQUIRED_SOURCE")
        except ArtifactError as exc:
            if str(exc) == "DENIED":
                raise PermissionError from None
            if str(exc) == "STALE":
                raise StaleSnapshot from None
            report("ADVERSE_UNAVAILABLE" if ref in adverse else "UNAVAILABLE")
    return Batch(snapshot_ref=job.snapshotRef, manifest_ref=job.manifestRef, request_digest=request,
                 criterion=job.criterion, stage=job.stage, candidates=tuple(candidates), coverage=tuple(coverage))
