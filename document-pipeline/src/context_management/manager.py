"""Public async facade. The portal supplies request revisions and invalidates old runs."""
from functools import wraps
from dataclasses import replace
from hashlib import sha256
from typing import Protocol

from .artifacts import ArtifactError, Artifacts
from .candidates import MissingPolicy, legal, project
from .cache import selection_key
from .contract import Frozen, Ref
from .graph import run_context_graph
from .inventory import InventoryMessage, Page, Snapshot, StaleSnapshot
from .packing import ContextPlan, Overhead, PackingError
from .planning import Planning, field, hydrate, plan_key
from .selection import fingerprint


class Expansion(Frozen):
    plan_ref: Ref
    item_ref: Ref


class Revisions(Protocol):
    async def revise(self, job: Snapshot, overhead: Overhead) -> bytes:
        """Atomically supersede the current portal request and return its new queue message."""
        ...


def safe(operation):
    @wraps(operation)
    async def guarded(*args, **kwargs):
        try:
            return await operation(*args, **kwargs)
        except PackingError as error:
            code = error.code
        except PermissionError:
            code = "DENIED"
        except StaleSnapshot:
            code = "STALE"
        except MissingPolicy:
            code = "MISSING_POLICY"
        except ArtifactError as error:
            code = str(error) if str(error) in ("DENIED", "STALE") else "REFERENCE_STALE"
        except Exception:
            code = "BLOCKED"
        # Outside any exception handler, including context-manager teardown.
        raise PackingError(code)
    return guarded


@safe
async def _next_package(stream):
    return await anext(stream, None)


class ContextManager:
    """One authorized request lineage per instance. No body or permission cache."""
    def __init__(self, graph, portal, store, selection, planning: Planning, revisions: Revisions, *, coverage=None):
        self.graph, self.portal, self.store = graph, portal, store
        self.selection, self.planning, self.revisions = selection, planning, revisions
        self._current = None
        self.coverage = coverage

    async def _snapshot(self, ref):
        expected = await self.portal.authorize(ref)
        if not expected:
            raise PermissionError
        raw = await self.portal.read_authorized(ref)
        job = Snapshot.model_validate_json(raw)
        binding = await self.portal.resolve_run(ref)
        if (job.runRef != ref or sha256(raw).hexdigest() != expected or binding.digest != expected
                or binding.scope_ref != job.scopeRef or job.configDigest != fingerprint(self.selection.config)):
            raise StaleSnapshot
        return job, expected

    @safe
    async def build_context(self, request: bytes) -> ContextPlan:
        message = InventoryMessage.model_validate_json(request)
        job, expected = await self._snapshot(message.runRef)
        if self._current and self._current[1] != expected:
            raise StaleSnapshot
        return await self._build(request, job, expected, self.planning)

    async def _build(self, message, job, expected, services):
        result = await run_context_graph(self.graph, message, self.portal, store=self.store,
                                         selection=self.selection, planning=services, coverage=self.coverage)
        return await self._accept(job, expected, services, result)

    async def _accept(self, job, expected, services, result):
        if result["status"] not in ("READY_FOR_RECONCILIATION", "COMPLETE_PLAN", "PARTIAL_PLAN") or not result.get("plan_ref"):
            raise PackingError(result.get("blocker") or result["status"])
        ref = result["plan_ref"]
        plan = await self._read(job, expected, ref, services)
        self._current = (job.runRef, expected, ref)
        self.planning = services
        return plan

    async def _read(self, job, expected, ref, services):
        if (await self._snapshot(job.runRef))[1] != expected:
            raise StaleSnapshot
        plan = ContextPlan.model_validate(await services.manifests.read(job, ref))
        if (plan.request_digest != expected or plan.plan_ref != ref or plan_key(job, plan) != ref
                or plan.limits != services.limits or plan.revision != job.requestRevision):
            raise StaleSnapshot
        await self._policy(job, plan)
        return plan

    async def _policy(self, job, plan):
        rule = self.selection.config.resolve(job.criterion, job.stage)[1]
        release = await legal(job, self.selection, rule)
        if [m.item for m in plan.items if m.item.kind == "approved_policy"] != ([release] if release else []):
            raise StaleSnapshot
        data = await project(job, plan.request_digest, self.selection)
        if selection_key(job, data, release, None, plan.limits) != plan.dependency_digest:
            raise StaleSnapshot
        if (await self._snapshot(job.runRef))[1] != plan.request_digest:
            raise StaleSnapshot

    async def _active(self, ref):
        current = self._current
        if not current or current[2] != ref:
            raise StaleSnapshot
        job, expected = await self._snapshot(current[0])
        if current[1] != expected:
            raise StaleSnapshot
        return job, await self._read(job, expected, ref, self.planning)

    async def _reader(self, job, plan):
        async def check():
            if not self._current or self._current[2] != plan.plan_ref:
                raise StaleSnapshot
            if (await self._snapshot(job.runRef))[1] != plan.request_digest:
                raise StaleSnapshot

        inventory = []
        for offset in range(0, job.count, 25):
            await check()
            page = Page.model_validate_json(await self.portal.read_page(job.runRef, job.manifestRef, offset))
            if page.offset != offset or page.manifestRef != job.manifestRef:
                raise StaleSnapshot
            inventory.extend(page.items)
        data = "[" + ",".join(i.model_dump_json() for i in inventory) + "]"
        if len(inventory) != job.count or sha256(data.encode()).hexdigest() != job.inventoryDigest:
            raise StaleSnapshot
        return Artifacts(self.store, job.scopeRef, job.snapshotRef, tuple(inventory), check)

    async def iter_packages(self, plan_ref):
        stream = self._packages(plan_ref)
        while (package := await _next_package(stream)) is not None:
            yield package

    async def _packages(self, plan_ref):
        job, plan = await self._active(plan_ref)
        reader = await self._reader(job, plan)
        lookup = {m.item.item_ref: m for m in plan.items}
        for i, spec in enumerate(plan.packages):
            await reader.check()
            await self._policy(job, plan)
            package = await hydrate(job, reader, self.planning, i, plan_ref, spec, lookup)
            if package.tokens != spec.tokens or package.tokens > plan.limits.capacity:
                raise PackingError("SIZE_DRIFT")
            await self._policy(job, plan)
            await reader.check()
            if self.coverage:
                receipt = await self.coverage.deliver(job, plan, i)
                package = package.model_copy(update={"delivery": receipt})
                await reader.check()
            yield package

    @safe
    async def acknowledge(self, plan_ref, receipt, result):
        """Consumer-only acknowledgment of context consumption."""
        job, plan = await self._active(plan_ref)
        if not self.coverage or receipt.plan_digest != fingerprint(plan):
            raise StaleSnapshot
        return await self.coverage.acknowledge(job, receipt, result)

    @safe
    async def coverage_report(self, request):
        job, _ = await self._snapshot(InventoryMessage.model_validate_json(request).runRef)
        return await self.coverage.report(job)

    @safe
    async def expand_reference(self, ref: Expansion, remaining_budget: int):
        job, plan = await self._active(ref.plan_ref)
        measured = next((m for m in plan.items if m.item.item_ref == ref.item_ref), None)
        if not measured:
            raise PermissionError
        reader = await self._reader(job, plan)
        value = await field(job, reader, self.planning, measured.item)
        tokens = self.planning.count(value.serialize())
        if not measured.summary_digest and (
                fingerprint(value) != measured.field_digest or tokens != measured.tokens):
            raise PackingError("SIZE_DRIFT")
        if type(remaining_budget) is not int or tokens > min(remaining_budget, plan.limits.capacity):
            raise PackingError("CAPACITY_OVERFLOW")
        await self._policy(job, plan)
        await reader.check()
        return value

    @safe
    async def repack(self, plan_ref, actual_overhead: Overhead) -> ContextPlan:
        job, old = await self._active(plan_ref)
        overhead = Overhead.model_validate(actual_overhead)
        if overhead == old.limits.overhead:
            raise PackingError("NO_PROGRESS")
        message = await self.revisions.revise(job, overhead)
        self._current = None
        new, expected = await self._snapshot(InventoryMessage.model_validate_json(message).runRef)
        pins = ("scopeRef", "caseId", "revision", "folderId", "criterion", "stage",
                "inventoryDigest", "policy", "configDigest")
        if new.requestRevision <= job.requestRevision or any(getattr(job, p) != getattr(new, p) for p in pins):
            raise StaleSnapshot
        limits = old.limits.model_copy(update={"overhead": overhead})
        self.planning = replace(self.planning, limits=limits)
        return await self._build(message, new, expected, self.planning)
