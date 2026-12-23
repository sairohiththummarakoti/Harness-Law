"""Independent denominators and exact-set reconciliation. No bodies or case data."""
from collections import Counter
from typing import Literal

from .artifacts import ArtifactError
from .contract import Criterion, Digest, Frozen, Ref
from .inventory import SelectionStage, StaleSnapshot
from .packing import ContextPlan, PackingError
from .planning import checksum
from .selection import Preview, fingerprint, handle


class Fragment(Frozen):
    unit: Ref
    passage: Ref
    digest: Digest


class Source(Frozen):
    ref: Ref
    version: Digest
    assigned: bool
    precision: Literal["file_only", "uncertain", "located", "partial", "none"]
    fragments: tuple[Fragment, ...] = ()
    duplicate_of: Ref | None = None
    original: Digest | None = None
    blockers: tuple[str, ...] = ()
    missing_pages: tuple[int, ...] = ()


class Baseline(Frozen):
    inventory_digest: Digest
    sources: tuple[Source, ...]


async def enumerate_sources(job, artifacts):
    sources, originals = [], {}
    for item in await artifacts.list_inventory():
        ref, version = item.sourceRef, item.versionDigest
        common = dict(ref=ref, version=version, assigned=item.classification == "confirmed_association")
        try:
            doc = await artifacts.load_reference(ref)
            original = await artifacts.original_digest(ref)
            first = originals.setdefault(original, ref)
            fragments = tuple(Fragment(unit=handle("unit", ref, version, u.upstream_id or i),
                                       passage=handle("passage", ref, version, i), digest=checksum(u.text))
                              for i, u in enumerate(doc.units))
            reasons = []
            if doc.gaps:
                reasons.append("MISSING_PAGE")
            if doc.extraction == "partial":
                reasons.append("PARTIAL")
            if any(u.overlap_tokens for u in doc.units):
                reasons.append("OVERLAP")
            sources.append(Source(**common, fragments=fragments, precision=doc.extraction,
                                  original=original, duplicate_of=first if first != ref else None,
                                  blockers=tuple(reasons), missing_pages=doc.gaps))
        except ArtifactError as error:
            if str(error) == "DENIED":
                raise PermissionError from None
            if str(error) == "STALE":
                raise StaleSnapshot from None
            sources.append(Source(**common, precision="none", blockers=(str(error),)))
    if len(sources) != job.count:
        raise StaleSnapshot
    return Baseline(inventory_digest=job.inventoryDigest, sources=tuple(sources))


class Disposition(Frozen):
    source: Source
    eligible: bool
    exclusion: Literal["OTHER_CRITERION"] | None = None
    blockers: tuple[str, ...] = ()


class Assignment(Frozen):
    scope: Ref
    snapshot: Ref
    criterion: Criterion
    stage: SelectionStage
    request: Digest
    plan_digest: Digest
    plan_ref: Ref | None


class Publication(Frozen):
    assignment: Assignment
    status: Literal["COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE"]
    documents: tuple[Disposition, ...]
    included: tuple[Ref, ...]
    deferred: tuple[tuple[Ref, str], ...]
    batches: tuple[tuple[Ref, tuple[Ref, ...]], ...]


def reconcile(job, baseline: Baseline, preview: Preview, plan: ContextPlan | None):
    sources = {s.ref: s for s in baseline.sources}
    if (baseline.inventory_digest != job.inventoryDigest or len(sources) != job.count
            or len(baseline.sources) != job.count or preview.snapshot_ref != job.snapshotRef
            or preview.manifest_ref != job.manifestRef or preview.criterion != job.criterion
            or preview.stage != job.stage or {o.source_ref for o in preview.coverage} != sources.keys()):
        raise PackingError("INVALID_PLAN")
    reasons = {r: set() for r in sources}
    for o in preview.coverage:
        if o.version != sources[o.source_ref].version or o.criterion != job.criterion:
            raise StaleSnapshot
        reasons[o.source_ref].add(o.reason)
    fragments, documents = {}, []
    for s in sources.values():
        if s.duplicate_of:
            root = sources.get(s.duplicate_of)
            if not root or root.duplicate_of or not root.original or root.original != s.original:
                raise PackingError("INVALID_PLAN")
        flags = reasons[s.ref]
        other = "OTHER_CRITERION" in flags
        if s.assigned == (other or "UNASSIGNED" in flags):
            raise PackingError("INVALID_PLAN")
        blockers = set(s.blockers) | (flags & {"UNASSIGNED", "UNAVAILABLE", "ADVERSE_UNAVAILABLE"})
        if not s.fragments:
            blockers.add("NO_UNITS")
        documents.append(Disposition(source=s, eligible=s.assigned, exclusion="OTHER_CRITERION" if other else None,
                                     blockers=tuple(sorted(blockers))))
        for f in s.fragments:
            if f.passage in fragments:
                raise PackingError("INVALID_PLAN")
            fragments[f.passage] = (s, f)
    included = set()
    decisions = {d.item.item_ref: d for d in preview.decisions}
    if len(decisions) != len(preview.decisions):
        raise PackingError("INVALID_PLAN")
    deferred = {}
    for d in preview.decisions:
        if d.item.kind == "passage":
            if d.item.item_ref not in fragments:
                raise PackingError("INVALID_PLAN")
            if d.included:
                included.add(d.item.item_ref)
            else:
                deferred[d.item.item_ref] = d.reason
    batches, scheduled = [], set()
    if plan:
        if (plan.request_digest != preview.request_digest or plan.selection_digest != fingerprint(preview)
                or plan.snapshot_ref != job.snapshotRef):
            raise StaleSnapshot
        items = {m.item.item_ref: m for m in plan.items}
        if (not plan.packages or len(items) != len(plan.items)
                or any(k not in decisions or m.item != decisions[k].item for k, m in items.items())
                or any(d.included and (k not in items or (d.priority == "mandatory" and not items[k].required))
                       for k, d in decisions.items())):
            raise PackingError("INVALID_PLAN")
        seen = Counter()
        plan_digest = fingerprint(plan)
        for i, spec in enumerate(plan.packages):
            if len(set(spec.refs)) != len(spec.refs) or not set(spec.refs) <= items.keys():
                raise PackingError("INVALID_PLAN")
            seen.update(spec.refs)
            passages = []
            for ref in spec.refs:
                item = items[ref].item
                if item.kind != "passage":
                    continue
                if ref not in fragments or ref in scheduled:
                    raise PackingError("INVALID_PLAN")
                s, f = fragments[ref]
                if not s.assigned or (item.source_ref, item.version, item.content_digest) != (s.ref, s.version, f.digest):
                    raise PackingError("INVALID_PLAN")
                scheduled.add(ref)
                passages.append(ref)
            batches.append((handle("batch", plan_digest, i), tuple(passages)))
        deferred_ids = {d.item_ref for d in plan.deferred}
        if len(deferred_ids) != len(plan.deferred):
            raise PackingError("INVALID_PLAN")
        for d in plan.deferred:
            if d.item_ref not in items or items[d.item_ref].required or seen[d.item_ref]:
                raise PackingError("INVALID_PLAN")
            if d.item_ref in fragments:
                deferred[d.item_ref] = d.reason
        if any(seen[k] != (len(batches) if m.shared else 1) for k, m in items.items()
               if k not in deferred_ids):
            raise PackingError("INVALID_PLAN")
        included.update(scheduled)
    expected = {r for r, (s, _) in fragments.items() if s.assigned}
    complete = bool(expected and plan and expected == scheduled and not any(d.blockers for d in documents))
    status = "EMPTY_SCOPE" if not sources else "COMPLETE_PLAN" if complete else "PARTIAL_PLAN"
    assignment = Assignment(scope=job.scopeRef, snapshot=job.snapshotRef, criterion=job.criterion,
                            stage=job.stage, request=preview.request_digest, plan_digest=fingerprint(plan or preview),
                            plan_ref=plan.plan_ref if plan else None)
    return Publication(assignment=assignment, status=status, documents=tuple(documents), batches=tuple(batches),
                       included=tuple(sorted(included)), deferred=tuple(sorted((k, v) for k, v in deferred.items()
                                                                            if k not in scheduled)))


class Counts(Frozen):
    total: int
    included: int
    scheduled: int
    delivered: int
    processed: int
    failed: int
    deferred: int
    reference_only: int
    excluded: int
    unresolved: int


class Report(Frozen):
    status: Literal["COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE"]
    documents: Counts
    units: Counts
    passages: Counts
    candidates: int
    linked_copies: int
    distinct_sources: int
    reasons: tuple[tuple[str, int], ...]
    consumed: bool


def report(pub: Publication, events: dict[str, str | None]):
    batches = dict(pub.batches)
    if (len(batches) != len(pub.batches) or not events.keys() <= batches.keys()
            or any(v not in (None, "success", "failed") for v in events.values())):
        raise PackingError("INVALID_PLAN")
    scheduled = {p for ps in batches.values() for p in ps}
    expected = {f.passage for d in pub.documents if d.eligible for f in d.source.fragments}
    if (sum(map(len, batches.values())) != len(scheduled) or not scheduled <= expected
            or (pub.status == "COMPLETE_PLAN" and (not expected or scheduled != expected
                or any(d.blockers or (d.eligible and not d.source.fragments) for d in pub.documents)))):
        raise PackingError("INVALID_PLAN")
    delivered = {p for k in events for p in batches[k]}
    processed = {p for k, v in events.items() if v == "success" for p in batches[k]}
    failed = {p for k, v in events.items() if v == "failed" for p in batches[k]}
    deferred = dict(pub.deferred)
    reasons = Counter(deferred.values())
    if failed:
        reasons["CONSUMPTION_FAILED"] = len(failed)
    references = expected - scheduled - deferred.keys()
    if references:
        reasons["REFERENCE_ONLY"] = len(references)
    doc_rows, units, passages = [], {}, []
    for d in pub.documents:
        reasons.update(d.blockers)
        if d.exclusion:
            reasons[d.exclusion] += 1
        doc_rows.append((d, {f.passage for f in d.source.fragments}))
        for f in d.source.fragments:
            units.setdefault((d.source.ref, f.unit), (d, set()))[1].add(f.passage)
            passages.append((d, {f.passage}))

    def counts(rows):
        def covered(ids):
            return sum(bool(ps) and ps <= ids for _, ps in rows)
        return Counts(total=len(rows), included=covered(set(pub.included)), scheduled=covered(scheduled),
                      delivered=covered(delivered), processed=sum(bool(ps) and ps <= processed and not d.blockers
                                                               for d, ps in rows),
                      failed=sum(bool(ps & failed) for _, ps in rows),
                      deferred=sum(bool(ps & deferred.keys()) for _, ps in rows),
                      reference_only=sum(d.eligible and bool(ps - scheduled - deferred.keys()) for d, ps in rows),
                      excluded=sum(bool(d.exclusion) for d, _ in rows),
                      unresolved=sum(bool(d.blockers) for d, _ in rows))
    candidates = [d.source for d in pub.documents if d.eligible]
    distinct = len({s.duplicate_of or s.ref for s in candidates})
    return Report(status=pub.status, documents=counts(doc_rows), units=counts(units.values()),
                  passages=counts(passages), candidates=len(candidates), distinct_sources=distinct,
                  linked_copies=len(candidates)-distinct, reasons=tuple(sorted(reasons.items())),
                  consumed=pub.status == "COMPLETE_PLAN" and bool(batches) and
                  all(events.get(k) == "success" for k in batches))
