"""Deterministic context accounting. Serialized content excludes all six overhead categories."""
import json
from hashlib import sha256
from typing import Literal, Protocol

from pydantic import model_validator

from .contract import Digest, Frozen, Label, Ref
from .models import Count
from .selection import Descriptor

Mode = Literal["focused", "exhaustive"]
Bucket = Literal["profile", "policy", "facts", "originals", "conflicts", "prior"]
QUOTAS = (("profile", 5), ("policy", 15), ("facts", 25),
          ("originals", 35), ("conflicts", 15), ("prior", 5))
Blocker = Literal["UNKNOWN_TOKENIZER", "UNKNOWN_FRAMING", "BASE_OVERFLOW", "ITEM_TOO_LARGE",
                  "GROUP_TOO_LARGE", "OUTSTANDING_SOURCE", "NO_PROGRESS", "REPACK_LIMIT",
                  "SIZE_DRIFT", "REFERENCE_STALE", "CAPACITY_OVERFLOW", "INVALID_PLAN",
                  "DENIED", "STALE", "BLOCKED", "MISSING_POLICY", "INCOMPLETE", "PENDING_INPUT",
                  "EMPTY_SCOPE", "CONFLICT", "IN_PROGRESS", "WAITING", "PARTIAL_PLAN"]


class PackingError(Exception):
    def __init__(self, code: Blocker):
        from typing import get_args
        self.code = code if code in get_args(Blocker) else "BLOCKED"
        super().__init__(self.code)


class Overhead(Frozen):
    instructions: Count
    task: Count
    tools: Count
    framing: Count
    output: Count
    safety: Count

    @property
    def total(self):
        return sum(self.model_dump().values())


class Limits(Frozen):
    model: Label
    version: Label
    framing_version: Label | None
    window: Count
    overhead: Overhead
    mode: Mode = "focused"

    @property
    def capacity(self):
        return self.window - self.overhead.total


class Tokenizer(Protocol):
    def supports(self, model: str, version: str) -> bool: ...
    def count(self, content: str) -> int: ...


class OfflineTokenizer:
    """Only pre-provisioned encodings. No implicit download or guessed fallback."""
    def __init__(self, encoding):
        import tiktoken
        if not isinstance(encoding, tiktoken.Encoding):
            raise PackingError("UNKNOWN_TOKENIZER")
        self.encoding = encoding
        self.cache_version = f"tiktoken/{tiktoken.__version__}/{encoding.name}"

    def supports(self, model, version):
        return (model, version, self.encoding.name) in {
            ("gpt-4", "0613", "cl100k_base"), ("gpt-4o", "2024-08-06", "o200k_base")}

    def count(self, content):
        return len(self.encoding.encode_ordinary(content))


def count_tokens(counter: Tokenizer, limits: Limits, content: str) -> int:
    if limits.framing_version != "measured-v1":
        raise PackingError("UNKNOWN_FRAMING")
    if not counter.supports(limits.model, limits.version):
        raise PackingError("UNKNOWN_TOKENIZER")
    value = counter.count(content)
    if type(value) is not int or value < 0 or (content and not value):
        raise PackingError("UNKNOWN_TOKENIZER")
    return value


class Content(Frozen):
    item_ref: Ref
    label: Label
    text: str
    source_ref: Ref | None = None
    version: Digest
    ordinal: Count | None = None
    headers: tuple[str, ...] = ()

    def serialize(self):
        # JSON lines provide escaping, deterministic separators and compact labels.
        return json.dumps(self.model_dump(exclude_none=True, exclude_defaults=True),
                          ensure_ascii=False, separators=(",", ":")) + "\n"


class Measured(Frozen):
    item: Descriptor
    bucket: Bucket
    tokens: Count
    required: bool
    shared: bool = False
    group: Ref | None = None
    boundary: Ref | None = None
    summary_digest: Digest | None = None
    field_digest: Digest | None = None

    @model_validator(mode="after")
    def valid(self):
        if not self.tokens or (self.shared and not self.required):
            raise ValueError("invalid_cost")
        if self.summary_digest and (self.required or self.bucket != "prior"):
            raise ValueError("invalid_summary")
        return self


class BatchSpec(Frozen):
    refs: tuple[Ref, ...]
    tokens: Count
    reconcile: tuple[Ref, ...] = ()


class Deferred(Frozen):
    item_ref: Ref
    reason: Literal["FOCUSED_LIMIT", "ITEM_TOO_LARGE", "GROUP_TOO_LARGE"]


class Schedule(Frozen):
    batches: tuple[BatchSpec, ...]
    deferred: tuple[Deferred, ...]


class ContextPlan(Frozen):
    schema_version: Literal["context.plan.v1"] = "context.plan.v1"
    plan_ref: Ref
    snapshot_ref: Ref
    selection_digest: Digest
    dependency_digest: Digest
    request_digest: Digest
    revision: Count
    limits: Limits
    capacity: Count
    attempts: Count
    items: tuple[Measured, ...]
    packages: tuple[BatchSpec, ...]
    deferred: tuple[Deferred, ...]
    status: Literal["READY_FOR_RECONCILIATION"] = "READY_FOR_RECONCILIATION"

    def logical_digest(self) -> Digest:
        """Compare semantic scheduling results only. Never substitute for the delivery binding."""
        body = self.model_dump_json(exclude={"plan_ref", "attempts", "capacity"})
        return sha256(body.encode()).hexdigest()


class Delivery(Frozen):
    scope: Ref
    snapshot: Ref
    criterion: Label
    stage: Label
    plan_digest: Digest
    batch_id: Ref
    attempt: Count


class ContextPackage(Frozen):
    delivery: Delivery | None = None
    plan_ref: Ref
    index: Count
    fields: tuple[Content, ...]
    tokens: Count

    def serialize(self):
        return "".join(f.serialize() for f in self.fields)


def pack(items: tuple[Measured, ...], capacity: int, mode: Mode) -> Schedule:
    """Finite first fit. A group splits only between explicitly distinct source boundaries."""
    if type(capacity) is not int or capacity < 0:
        raise PackingError("BASE_OVERFLOW")
    if mode not in ("focused", "exhaustive"):
        raise PackingError("INVALID_PLAN")
    unique = {}
    for m in items:
        if unique.setdefault(m.item.item_ref, m) != m:
            raise PackingError("INVALID_PLAN")
    shared = [m for m in unique.values() if m.shared]
    base = sum(m.tokens for m in shared)
    room = capacity - base
    if room < 0:
        raise PackingError("BASE_OVERFLOW")
    groups = {}
    for m in unique.values():
        if not m.shared:
            groups.setdefault(m.group or m.item.item_ref, []).append(m)
    bins, sizes, links = [[]], [0], [set()]
    deferred, optional = [], []

    def place(chunk, required, link=None):
        size = sum(x.tokens for x in chunk)
        if size > room:
            reason = "ITEM_TOO_LARGE" if len(chunk) == 1 else "GROUP_TOO_LARGE"
            if required:
                raise PackingError(reason)
            deferred.extend(Deferred(item_ref=x.item.item_ref, reason=reason) for x in chunk)
            return
        target = next((i for i, used in enumerate(sizes) if used + size <= room), None)
        if target is None:
            if not required and mode == "focused":
                deferred.extend(Deferred(item_ref=x.item.item_ref, reason="FOCUSED_LIMIT") for x in chunk)
                return
            target = len(bins)
            bins.append([])
            sizes.append(0)
            links.append(set())
        bins[target].extend(chunk)
        sizes[target] += size
        if link:
            links[target].add(link)

    for key, group in groups.items():
        required = any(m.required for m in group)
        parts = {}
        if sum(m.tokens for m in group) > room and all(m.boundary for m in group):
            for m in group:
                parts.setdefault(m.boundary, []).append(m)
        split = len(parts) > 1
        for chunk in parts.values() if split else (group,):
            if required:
                place(chunk, True, key if split else None)
            else:
                optional.append((chunk, key if split else None))

    # Soft first pass over remaining aggregate space, then lend all unused shares.
    spare = room * len(bins) - sum(sizes)
    shares = {bucket: spare * weight // 100 for bucket, weight in QUOTAS}
    spill = []
    for chunk, link in optional:
        cost = sum(m.tokens for m in chunk)
        bucket = chunk[0].bucket
        if cost <= shares[bucket]:
            place(chunk, False, link)
            shares[bucket] -= cost
        else:
            spill.append((chunk, link))
    for chunk, link in spill:
        place(chunk, False, link)
    batches = tuple(BatchSpec(refs=tuple(x.item.item_ref for x in shared + group),
                              tokens=base + size, reconcile=tuple(sorted(deps)))
                    for group, size, deps in zip(bins, sizes, links))
    if not unique:
        raise PackingError("NO_PROGRESS")
    return Schedule(batches=batches, deferred=tuple(deferred))
