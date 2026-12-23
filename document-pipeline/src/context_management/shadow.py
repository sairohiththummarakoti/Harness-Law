"""Opt-in local context consumer. No hosted queue binding, fallback saver or remote calls."""
from typing import Literal, Protocol

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from .contract import Frozen, Ref
from .durable import LocalLedger
from .graph import Resume, run_context_graph
from .inventory import InventoryMessage, Snapshot, StaleSnapshot
from .manager import ContextManager
from .packing import PackingError
from .planning import checksum


class Controls(Protocol):
    async def cancelled(self, job: Snapshot) -> bool:
        """Check current scope and the specific job correlation on the server."""
        ...


class Diagnostics(Frozen):
    graph_version: Literal["ContextGraph/09"] = "ContextGraph/09"
    run_ref: Ref | None = None
    status: Literal["DISABLED", "COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE", "WAITING",
                    "BLOCKED", "DENIED", "CANCELLED", "STALE", "IN_PROGRESS", "CONFLICT"]
    plan_ref: Ref | None = None
    sources: int = 0
    batches: int = 0
    passages: int = 0
    located: int = 0
    file_only: int = 0
    processed: int = 0
    blockers: tuple[str, ...] = ()
    trace: tuple[str, ...] = ()


async def _trace(manager, job, expected):
    # Read only the current server-bound execution. Never emit checkpoints or task inputs.
    if (await manager._snapshot(job.runRef))[1] != expected:
        raise StaleSnapshot
    binding = await manager.portal.resolve_run(job.runRef)
    if binding.digest != expected or binding.scope_ref != job.scopeRef:
        raise StaleSnapshot
    graph = manager.graph._compiled
    steps = []
    async for state in graph.aget_state_history({"configurable": {"thread_id": binding.thread}}, limit=32):
        steps.append(tuple(name for name in state.next if name in graph.nodes and not name.startswith("__")))
    if (await manager._snapshot(job.runRef))[1] != expected:
        raise StaleSnapshot
    return tuple(name for step in reversed(steps) for name in step)[:64]


async def _cancelled(controls, job):
    cancelled = await controls.cancelled(job)
    if type(cancelled) is not bool:
        raise PermissionError
    return cancelled


async def _verify_sources(manager, job, plan, controls):
    reader = await manager._reader(job, plan)
    items = {m.item.item_ref: m.item for m in plan.items}
    versions = {i.sourceRef: i.versionDigest for i in await reader.list_inventory()}
    located = file_only = batches = 0
    stream = manager.iter_packages(plan.plan_ref)
    for _ in plan.packages:
        if await _cancelled(controls, job):
            return None
        package = await anext(stream)
        batches += 1
        for value in package.fields:
            if value.label != "passage":
                continue
            item = items[value.item_ref]
            if (item.kind != "passage" or versions.get(value.source_ref) != value.version
                    or (item.source_ref, item.source_version, item.ordinal) !=
                    (value.source_ref, value.version, value.ordinal)):
                raise StaleSnapshot
            unit = await reader.get_passage(value.source_ref, value.ordinal)
            if unit.text != value.text or checksum(unit.text) != item.content_digest:
                raise StaleSnapshot
            if unit.locations:
                located += 1
            else:
                file_only += 1
    await reader.check()
    return batches, located, file_only


async def run_shadow(manager: ContextManager, message: bytes, controls: Controls, *,
                     local: bool = False, resume: Resume | None = None) -> Diagnostics:
    if local is not True:
        return Diagnostics(status="DISABLED")
    try:
        if (type(message) is not bytes or len(message) > 256 or not isinstance(manager.coverage, LocalLedger)
                or not isinstance(manager.graph._compiled.checkpointer, AsyncSqliteSaver)):
            return Diagnostics(status="BLOCKED")
        ref = InventoryMessage.model_validate_json(message).runRef
        job, expected = await manager._snapshot(ref)
        if job.stage == "context":
            return Diagnostics(status="BLOCKED")
        if await _cancelled(controls, job):
            return Diagnostics(status="CANCELLED", run_ref=ref)
        result = await run_context_graph(manager.graph, message, manager.portal, store=manager.store,
                                         selection=manager.selection, planning=manager.planning,
                                         coverage=manager.coverage, resume=resume)
        status = result["status"]
        if status in ("DENIED", "STALE"):
            return Diagnostics(status=status)
        if (await manager._snapshot(ref))[1] != expected:
            raise StaleSnapshot
        if status not in ("COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE"):
            code = result.get("blocker") or status
            return Diagnostics(status=status if status in ("WAITING", "CONFLICT", "IN_PROGRESS") else "BLOCKED",
                               run_ref=ref, blockers=(code,))
        trace = await _trace(manager, job, expected)
        if await _cancelled(controls, job):
            return Diagnostics(status="CANCELLED", run_ref=ref)
        batches = located = file_only = 0
        if status == "COMPLETE_PLAN":
            plan = await manager._accept(job, expected, manager.planning, result)
            counts = await _verify_sources(manager, job, plan, controls)
            if counts is None:
                return Diagnostics(status="CANCELLED", run_ref=ref)
            batches, located, file_only = counts
        report = await manager.coverage_report(message)
        if report.status != status or (await manager._snapshot(ref))[1] != expected:
            raise StaleSnapshot
        return Diagnostics(status=status, run_ref=ref, plan_ref=result.get("plan_ref"), trace=trace,
                           sources=report.documents.total, passages=located+file_only, located=located,
                           file_only=file_only, batches=batches, processed=report.documents.processed,
                           blockers=tuple(reason for reason, _ in report.reasons)[:12])
    except PermissionError:
        return Diagnostics(status="DENIED")
    except StaleSnapshot:
        return Diagnostics(status="STALE")
    except PackingError as error:
        return Diagnostics(status=error.code if error.code in ("DENIED", "STALE") else "BLOCKED",
                           blockers=(error.code,))
    except Exception:
        return Diagnostics(status="BLOCKED")
