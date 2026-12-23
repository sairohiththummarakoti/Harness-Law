"""Invocation-local measurement, external manifests and graph operations."""
from dataclasses import dataclass
from hashlib import sha256
from typing import Protocol

from .artifacts import Artifacts
from .cache import Cost, cost_key
from .candidates import CompactField, legal
from .contract import Digest, Frozen, Ref
from .inventory import Snapshot, StaleSnapshot
from .packing import (BatchSpec, Content, ContextPackage, ContextPlan, Limits, Measured,
                      PackingError, Schedule, Tokenizer, count_tokens, pack)
from .selection import Descriptor, Preview, fingerprint, handle


class Payloads(Protocol):
    async def resolve(self, job: Snapshot, item: Descriptor) -> str:
        """Reauthorize and resolve exact pinned record, profile field or approved release."""
        ...

    async def approved_summary(self, job: Snapshot, item: Descriptor) -> str | None:
        """Only explicitly permitted summaries of optional prior state."""
        ...


class Draft(Frozen):
    selection_digest: Digest
    limits: Limits
    capacity: int
    attempts: int
    items: tuple[Measured, ...]
    schedule: Schedule


class Manifests(Protocol):
    """Scoped immutable writes. Reads must reauthorize, including after supersession."""
    async def put(self, job: Snapshot, key: Ref, value: Limits | Draft | ContextPlan) -> None: ...
    async def read(self, job: Snapshot, key: Ref) -> Draft | ContextPlan: ...


@dataclass(frozen=True)
class Planning:
    limits: Limits
    counter: Tokenizer
    payloads: Payloads
    manifests: Manifests

    def count(self, text):
        return count_tokens(self.counter, self.limits, text)


def bucket(item):
    if item.kind == "approved_policy":
        return "policy"
    if item.kind == "profile":
        return "profile"
    if item.kind == "passage":
        return "originals"
    if item.kind in ("conflict", "limitation") or item.traits.competing:
        return "conflicts"
    if item.kind in ("verified_fact", "extracted_fact"):
        return "facts"
    return "prior"


def checksum(text):
    return sha256(text.encode()).hexdigest()


async def field(job, artifacts: Artifacts, services: Planning, item, summary=None):
    await artifacts.check()
    headers = ()
    label = item.kind
    if summary:
        text = await services.payloads.approved_summary(job, item)
        if not text or checksum(text) != summary:
            raise StaleSnapshot
        label = "approved_summary"
    elif item.kind == "control":
        text = f"{job.criterion}/{job.stage}/{job.requestRevision}"
    elif item.kind == "inventory":
        text = f"{job.count}/{job.inventoryDigest}"
    else:
        if item.kind == "passage":
            unit = await artifacts.get_passage(item.source_ref, item.ordinal)
            text, headers = unit.text, unit.headers
        else:
            text = await services.payloads.resolve(job, item)
        if type(text) is not str or not text:
            raise StaleSnapshot
        if item.kind == "profile":
            label = item.profile_field
            actual = fingerprint(CompactField(name=label, value=text))
        else:
            actual = checksum(text)
        if actual != item.content_digest:
            raise StaleSnapshot
    await artifacts.check()
    return Content(item_ref=item.item_ref, label=label, text=text, source_ref=item.source_ref,
                   version=item.version, ordinal=item.ordinal, headers=headers)


async def measure(job, artifacts, services, preview, cache):
    exhaustive = services.limits.mode == "exhaustive"
    obligations = {o.source_ref for o in preview.coverage if o.reason == "REQUIRED_SOURCE"}
    if any(o.reason.endswith("UNAVAILABLE") for o in preview.coverage):
        raise PackingError("OUTSTANDING_SOURCE")
    linked = {d.item.source_ref for d in preview.decisions if d.included and d.item.source_ref
              and (d.item.kind == "conflict" or d.item.traits.competing)}
    delivered = set()
    measured = []
    for d in preview.decisions:
        item = d.item
        original = item.kind == "passage"
        force = original and (exhaustive or item.source_ref in linked)
        if not d.included and not force:
            continue
        if original:
            delivered.add(item.source_ref)
        shared = item.kind in ("control", "inventory", "approved_policy")
        required = force or d.priority == "mandatory"
        group = item.traits.group_ref
        boundary = item.item_ref if original else item.source_ref
        if item.source_ref in linked:
            group = handle("conflict", job.snapshotRef)
            boundary = item.source_ref
        elif job.criterion == "C06" and item.source_ref and item.traits.topic in ("byline", "publication", "identifier"):
            group = handle("publication", item.source_ref)
            boundary = item.source_ref
        tokenizer = getattr(services.counter, "cache_version", None)
        reusable = original and type(tokenizer) is str and bool(tokenizer)
        if reusable:
            receipt = await artifacts.receipt_digest(item.source_ref)
            dependency = cost_key(job, item, receipt, services.limits, tokenizer)

            async def check():
                if await artifacts.receipt_digest(item.source_ref) != receipt:
                    raise StaleSnapshot

            prior = await cache.get(job.scopeRef, dependency, Cost, check)
            if prior:
                measured.append(Measured(item=item, tokens=prior.tokens, shared=False, required=required,
                                         bucket=bucket(item), group=group, boundary=boundary,
                                         field_digest=prior.field_digest))
                continue
        value = await field(job, artifacts, services, item)
        tokens = services.count(value.serialize())
        if reusable:
            await cache.put(job.scopeRef, dependency, Cost(tokens=tokens, field_digest=fingerprint(value)), check)
        summary = None
        if (not exhaustive and not required and not group and bucket(item) == "prior"
                and item.kind in ("feedback", "dependency", "approved_claim")):
            short = await services.payloads.approved_summary(job, item)
            if short:
                candidate = value.model_copy(update={"text": short, "label": "approved_summary"})
                if services.count(candidate.serialize()) < tokens:
                    value, summary = candidate, checksum(short)
                    tokens = services.count(value.serialize())
        measured.append(Measured(item=item, tokens=tokens, shared=shared, required=required,
                                 bucket=bucket(item), group=group, boundary=boundary,
                                 summary_digest=summary, field_digest=fingerprint(value)))
    if not linked <= delivered or (exhaustive and not obligations <= delivered):
        raise PackingError("OUTSTANDING_SOURCE")
    return tuple(measured)


async def hydrate(job, artifacts, services, index, plan_ref, spec: BatchSpec, lookup):
    fields = []
    for ref in spec.refs:
        m = lookup[ref]
        value = await field(job, artifacts, services, m.item, m.summary_digest)
        if fingerprint(value) != m.field_digest or services.count(value.serialize()) != m.tokens:
            raise PackingError("SIZE_DRIFT")
        fields.append(value)
    tokens = services.count("".join(v.serialize() for v in fields))
    return ContextPackage(plan_ref=plan_ref, index=index, fields=tuple(fields), tokens=tokens)


async def plan_batches(state, ctx, job, policy, digest):
    services = ctx.planning
    preview = Preview.model_validate(await ctx.selection.store.read(job, state["selection_ref"]))
    if (fingerprint(preview) != state["selection_digest"] or preview.request_digest != ctx.expected
            or preview.snapshot_ref != job.snapshotRef or preview.manifest_ref != job.manifestRef):
        raise StaleSnapshot
    if [d.item for d in preview.decisions if d.item.kind == "approved_policy"] != ([policy] if policy else []):
        raise StaleSnapshot
    capacity = state["capacity"] if state["attempts"] else services.limits.capacity
    if capacity < 0:
        raise PackingError("BASE_OVERFLOW")
    # An immutable request cannot be rerun under different accounting settings.
    await ctx.survey.artifacts.check()
    await services.manifests.put(job, handle(job.scopeRef, "budget", ctx.expected), services.limits)
    items = await measure(job, ctx.survey.artifacts, services, preview, ctx.selection.cache)
    schedule = pack(items, capacity, services.limits.mode)
    draft = Draft(selection_digest=state["selection_digest"], limits=services.limits, capacity=capacity,
                  attempts=state["attempts"], items=items, schedule=schedule)
    key = handle(job.scopeRef, "draft", fingerprint(draft))
    await ctx.survey.artifacts.check()
    await services.manifests.put(job, key, draft)
    return {"status": "PACKED", "draft_ref": key, "capacity": capacity}


def plan_key(job, plan):
    return handle(job.scopeRef, "plan", fingerprint(plan.model_copy(update={"plan_ref": job.snapshotRef})))


async def verify_batches(state, ctx, job, policy, digest):
    services = ctx.planning
    key = state["draft_ref"]
    draft = Draft.model_validate(await services.manifests.read(job, key))
    if (key != handle(job.scopeRef, "draft", fingerprint(draft)) or draft.limits != services.limits
            or draft.selection_digest != state["selection_digest"] or draft.capacity != state["capacity"]):
        raise StaleSnapshot
    lookup = {m.item.item_ref: m for m in draft.items}
    verified, over = [], 0
    for i, spec in enumerate(draft.schedule.batches):
        package = await hydrate(job, ctx.survey.artifacts, services, i, key, spec, lookup)
        over = max(over, package.tokens - services.limits.capacity)
        verified.append(spec.model_copy(update={"tokens": package.tokens}))
    if over > 0:
        smaller = draft.capacity - over
        signature = checksum(str([(s.refs, s.tokens) for s in verified]))
        if state.get("overflow_digest") == signature or smaller >= draft.capacity:
            raise PackingError("NO_PROGRESS")
        if draft.attempts >= 2:
            raise PackingError("REPACK_LIMIT")
        return {"status": "REPACK", "attempts": draft.attempts + 1,
                "capacity": smaller, "overflow_digest": signature}
    plan = ContextPlan(plan_ref=job.snapshotRef, snapshot_ref=job.snapshotRef,
                       dependency_digest=state["dependency_digest"],
                       selection_digest=draft.selection_digest, request_digest=ctx.expected,
                       revision=job.requestRevision, limits=draft.limits, capacity=draft.capacity,
                       attempts=draft.attempts, items=draft.items, packages=tuple(verified),
                       deferred=draft.schedule.deferred)
    plan = plan.model_copy(update={"plan_ref": plan_key(job, plan)})
    await ctx.survey.artifacts.check()
    await services.manifests.put(job, plan.plan_ref, plan)
    rule = ctx.selection.config.resolve(job.criterion, job.stage)[1]
    if await legal(job, ctx.selection, rule) != policy:
        raise StaleSnapshot
    return {"status": "READY_FOR_RECONCILIATION", "plan_ref": plan.plan_ref,
            "package_count": len(verified), "total_tokens": sum(s.tokens for s in verified)}
