"""Only the opaque run reference enters LangGraph."""
from dataclasses import dataclass
from hashlib import sha256
from typing import Annotated, Literal, NotRequired, Protocol, TypedDict, cast

from langgraph.errors import GraphRecursionError
from langgraph.types import Command, Overwrite, interrupt
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.runtime import Runtime
from pydantic import TypeAdapter

from .contract import ContextRequest, Digest, Message, Ref, VERSION
from .inventory import Binding, Claims, InventoryMessage, ManifestResolver, Page, Snapshot, StaleSnapshot
from .artifacts import ArtifactStore, Artifacts
from .inventory import PlanningStage
from .candidates import MissingPolicy, SelectionServices, collect, legal, project
from .cache import key as cache_key, selection_key
from .selection import Batch, Preview, fingerprint, handle, select_context
from .packing import PackingError
from .planning import Planning, plan_batches, plan_key, verify_batches
from .coverage import enumerate_sources, reconcile
from .durable import CoverageStore
from .survey import (MAX_WAVES, WIDTH, Result, Survey, dispatch, inspect_partition,
                     merge_results, partition, reconcile_wave, sends)

Status = Literal["AUTHORIZED", "BOUND_ONLY", "DENIED", "STALE", "UNSUPPORTED_VERSION", "BLOCKED",
                 "BOUND", "CONFLICT", "IN_PROGRESS", "EMPTY_SCOPE", "PENDING_INPUT", "INVENTORIED",
                 "INSPECTED", "NEXT_WAVE", "INCOMPLETE", "INVARIANT_FAILURE", "SELECTED",
                 "PACKED", "REPACK", "READY_FOR_RECONCILIATION", "COMPLETE_PLAN", "PARTIAL_PLAN",
                 "VERIFIED", "RETRY_INPUT", "WAITING"]


class ContextInput(TypedDict):
    run_ref: Ref


class ContextOutput(TypedDict):
    status: Status
    plan_ref: NotRequired[Ref | None]
    blocker: NotRequired[str | None]
    resume_token: NotRequired[Digest]


class ContextState(ContextInput, ContextOutput, total=False):
    dependency_digest: Digest | None
    input_retries: int
    baseline_ref: Ref
    coverage_ref: Ref
    draft_ref: Ref
    attempts: int
    capacity: int
    overflow_digest: Digest | None
    package_count: int
    total_tokens: int
    inventory_digest: Digest
    source_count: int
    available_count: int
    pending_count: int
    unresolved_count: int
    snapshot_ref: Ref
    manifest_ref: Ref
    criterion_key: str
    stage: PlanningStage
    profile_digest: Digest | None
    candidate_ref: Ref | None
    selection_ref: Ref | None
    selection_digest: Digest | None
    selected_count: int
    policy_ref: Ref
    config_digest: Digest
    wave: int
    results_by_id: Annotated[dict[str, Result], merge_results]
    cursor: int
    surveyed: int
    survey_digest: Digest | None
    issues: tuple[str, ...]


class Portal(Protocol):
    async def authorize(self, run_ref: str) -> str | None:
        """Current actor, consent and ownership check. Return server-pinned job digest or deny."""
        ...

    async def read_authorized(self, run_ref: str) -> bytes:
        """Atomically recheck access and current pins, then serialize the current TS snapshot."""
        ...


class InventoryPortal(Portal, ManifestResolver, Protocol):
    claims: Claims


@dataclass
class Invocation:
    portal: Portal
    expected: str | None
    binding: Binding | None = None
    store: ArtifactStore | None = None
    max_waves: int = MAX_WAVES
    survey: Survey | None = None
    selection: SelectionServices | None = None
    planning: Planning | None = None
    coverage: CoverageStore | None = None


_digest = TypeAdapter(Digest)


async def _authorized(portal: Portal, ref: str) -> str | None:
    try:
        return _digest.validate_python(await portal.authorize(ref), strict=True)
    except StaleSnapshot:
        raise
    except Exception:
        return None


async def _check(ctx: Invocation, ref: str) -> Status:
    try:
        current = await _authorized(ctx.portal, ref)
    except StaleSnapshot:
        return "STALE"
    if not current or not ctx.expected:
        return "DENIED"
    if current != ctx.expected:
        return "STALE"
    if ctx.binding:
        try:
            live = Binding.model_validate(await cast(InventoryPortal, ctx.portal).resolve_run(ref))
            if live.digest != current:
                return "STALE"
            if live != ctx.binding:
                return "DENIED" if live.scope_ref != ctx.binding.scope_ref else "STALE"
            raw = await ctx.portal.read_authorized(ref)
            if type(raw) is not bytes or len(raw) > 8192 or sha256(raw).hexdigest() != current:
                return "STALE"
            job = Snapshot.model_validate_json(raw)
            if job.scopeRef != live.scope_ref or job.runRef != ref:
                return "DENIED"
        except StaleSnapshot:
            return "STALE"
        except Exception:
            return "DENIED"
    return "AUTHORIZED"


async def validate_scope(state: ContextInput, runtime: Runtime[Invocation]) -> ContextOutput:
    return {"status": await _check(runtime.context, state["run_ref"]), "plan_ref": None, "blocker": None}


async def bind_snapshot(state: ContextState, runtime: Runtime[Invocation]) -> dict:
    ctx, ref = runtime.context, state["run_ref"]
    status = await _check(ctx, ref)
    if status != "AUTHORIZED":
        return {"status": status}
    try:
        raw = await ctx.portal.read_authorized(ref)
        if type(raw) is not bytes or len(raw) > 8192:
            return {"status": "BLOCKED"}
        if sha256(raw).hexdigest() != ctx.expected:
            return {"status": "STALE"}
        if _version(raw) != ("context.v2" if ctx.binding else VERSION):
            return {"status": "UNSUPPORTED_VERSION"}
        job = Snapshot.model_validate_json(raw) if ctx.binding else ContextRequest.model_validate_json(raw)
        if ctx.binding and job.scopeRef != ctx.binding.scope_ref:
            return {"status": "DENIED"}
        if job.runRef != ref:
            return {"status": "STALE"}
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        return {
            "snapshot_ref": job.snapshotRef,
            "manifest_ref": job.manifestRef if ctx.binding else job.selection.manifestRef,
            "criterion_key": job.criterion, "stage": job.stage, "config_digest": job.configDigest,
            **({"policy_ref": job.policy.policyRef} if job.policy else {}),
            **({"inventory_digest": job.inventoryDigest, "source_count": job.count} if ctx.binding else {}),
            "status": "BOUND" if ctx.binding else "BOUND_ONLY",
        }
    except StaleSnapshot:
        return {"status": "STALE"}
    except PermissionError:
        return {"status": "DENIED"}
    except Exception:
        # Never propagate raw adapter errors or validation details into pending writes.
        return {"status": "BLOCKED"}


async def inventory(state: ContextState, runtime: Runtime[Invocation]) -> dict:
    ctx, ref = runtime.context, state["run_ref"]
    count = state["source_count"]
    digest = sha256(b"[")
    last = ""
    available = pending = 0
    items = []
    try:
        for offset in range(0, count, 25):
            status = await _check(ctx, ref)
            if status != "AUTHORIZED":
                return {"status": status}
            raw = await cast(InventoryPortal, ctx.portal).read_page(ref, state["manifest_ref"], offset)
            if type(raw) is not bytes or len(raw) > 16384:
                return {"status": "BLOCKED"}
            page = Page.model_validate_json(raw)
            if (page.offset != offset or page.manifestRef != state["manifest_ref"]
                    or len(page.items) != min(25, count - offset)
                    or page.model_dump_json().encode() != raw):
                return {"status": "STALE"}
            for item in page.items:
                items.append(item)
                if item.sourceRef <= last:
                    return {"status": "STALE"}
                if last:
                    digest.update(b",")
                digest.update(item.model_dump_json().encode())
                last = item.sourceRef
                available += item.state == "available"
                pending += item.state == "pending"
        digest.update(b"]")
        if digest.hexdigest() != state["inventory_digest"]:
            return {"status": "STALE"}
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        async def guard():
            current = await _check(ctx, ref)
            if current == "STALE":
                raise StaleSnapshot
            if current != "AUTHORIZED":
                raise PermissionError

        # Reconstructed on every invocation. Only this invocation's workers share this index.
        if count or state["stage"] != "context":
            adapter = Artifacts(ctx.store, ctx.binding.scope_ref, state["snapshot_ref"], tuple(items), guard)
            costs = [(i.sourceRef, await adapter.measure(i.sourceRef)) for i in await adapter.list_inventory()]
            await guard()
            ctx.survey = Survey(adapter, partition(costs))
        return {"status": "INVENTORIED" if count else "EMPTY_SCOPE",
                "profile_digest": None, "candidate_ref": None, "selection_ref": None, "dependency_digest": None,
                "selection_digest": None, "selected_count": 0,
                "cursor": 0, "wave": 0, "surveyed": 0, "survey_digest": None,
                "results_by_id": Overwrite({}), "issues": (),
                "available_count": available, "pending_count": pending, "unresolved_count": count - available}
    except PermissionError:
        return {"status": "DENIED"}
    except StaleSnapshot:
        return {"status": "STALE"}
    except Exception:
        return {"status": "BLOCKED"}


async def _protected(state, ctx, operation):
    ref = state["run_ref"]
    try:
        await ctx.survey.artifacts.check()
        raw = await ctx.portal.read_authorized(ref)
        if sha256(raw).hexdigest() != ctx.expected:
            raise StaleSnapshot
        job = Snapshot.model_validate_json(raw)
        service = ctx.selection
        if not service or job.configDigest != fingerprint(service.config):
            return {"status": "BLOCKED"}
        profile, rule = service.config.resolve(job.criterion, job.stage)
        policy = await legal(job, service, rule)
        digest = handle_digest(profile, rule, policy)
        if state.get("profile_digest") and state["profile_digest"] != digest:
            raise StaleSnapshot
        if state.get("dependency_digest"):
            data = await project(job, ctx.expected, service)
            limits = ctx.planning.limits if ctx.planning else None
            if selection_key(job, data, policy, None, limits) != state["dependency_digest"]:
                raise StaleSnapshot
        await ctx.survey.artifacts.check()
        result = await operation(state, ctx, job, policy, digest)
        await ctx.survey.artifacts.check()
        return result
    except PackingError as error:
        return {"status": "BLOCKED", "blocker": error.code, "issues": (*state["issues"], error.code)}
    except MissingPolicy:
        return {"status": "BLOCKED", "blocker": "MISSING_POLICY", "issues": (*state["issues"], "MISSING_POLICY")}
    except PermissionError:
        return {"status": "DENIED"}
    except StaleSnapshot:
        return {"status": "STALE"}
    except Exception:
        return {"status": "BLOCKED"}


def handle_digest(profile, rule, policy):
    return sha256("".join(fingerprint(x) for x in (profile, rule, policy) if x).encode()).hexdigest()


async def resolve_profile(state: ContextState, runtime: Runtime[Invocation]):
    async def resolve(state, ctx, job, policy, digest):
        return {"profile_digest": digest}
    return await _protected(state, runtime.context, resolve)


async def collect_candidates(state: ContextState, runtime: Runtime[Invocation]):
    async def persist(state, ctx, job, policy, digest):
        extra = {}
        if ctx.coverage:
            baseline = await enumerate_sources(job, ctx.survey.artifacts)
            extra["baseline_ref"] = handle("baseline", fingerprint(baseline))
            await ctx.coverage.put(job, extra["baseline_ref"], baseline)
        unavailable = ctx.survey.unavailable_sources(state["results_by_id"])
        data = await project(job, ctx.expected, ctx.selection)
        limits = ctx.planning.limits if ctx.planning else None
        extra["dependency_digest"] = selection_key(job, data, policy, None, limits)
        survey = state["survey_digest"] or job.inventoryDigest
        dependency = selection_key(job, data, policy, survey, limits)
        cache, guard = ctx.selection.cache, ctx.survey.artifacts.check
        batch = await cache.get(job.scopeRef, dependency, Batch, guard)
        if batch is None:
            batch = await collect(job, ctx.expected, ctx.selection, ctx.survey.artifacts,
                                  survey, policy, unavailable, data)
            if not state["issues"] and not any(o.reason.endswith("UNAVAILABLE") for o in batch.coverage):
                await cache.put(job.scopeRef, dependency, batch, guard)
        key = handle(job.scopeRef, job.snapshotRef, "batch", fingerprint(batch))
        await ctx.survey.artifacts.check()
        await ctx.selection.store.put_if_identical(job, key, batch)
        return {"candidate_ref": key, **extra}
    return await _protected(state, runtime.context, persist)


async def select(state: ContextState, runtime: Runtime[Invocation]):
    async def persist(state, ctx, job, policy, digest):
        key = state["candidate_ref"]
        batch = Batch.model_validate(await ctx.selection.store.read(job, key))
        if (key != handle(job.scopeRef, job.snapshotRef, "batch", fingerprint(batch))
                or batch.request_digest != ctx.expected or batch.manifest_ref != job.manifestRef
                or (batch.criterion, batch.stage) != (job.criterion, job.stage)):
            raise StaleSnapshot
        cache, guard = ctx.selection.cache, ctx.survey.artifacts.check
        dependency = cache_key(state["dependency_digest"], fingerprint(batch))
        preview = await cache.get(job.scopeRef, dependency, Preview, guard)
        if preview is None:
            preview = select_context(batch, ctx.selection.config)
            await cache.put(job.scopeRef, dependency, preview, guard)
        checksum = fingerprint(preview)
        ref = handle(job.scopeRef, job.snapshotRef, "selection", checksum)
        await ctx.survey.artifacts.check()
        await ctx.selection.store.put_if_identical(job, ref, preview)
        if await legal(job, ctx.selection, ctx.selection.config.resolve(job.criterion, job.stage)[1]) != policy:
            raise StaleSnapshot
        issues = set(state["issues"])
        issues.update(o.reason for o in preview.coverage if o.reason.endswith("UNAVAILABLE"))
        status = state["status"]
        if status == "INSPECTED":
            status = "INCOMPLETE" if issues else "SELECTED"
        return {"selection_ref": ref, "selection_digest": checksum, "status": status,
                "attempts": 0, "overflow_digest": None, "plan_ref": None, "blocker": None,
                "issues": tuple(sorted(issues)), "selected_count": sum(d.included for d in preview.decisions)}
    return await _protected(state, runtime.context, persist)


async def pack_node(state: ContextState, runtime: Runtime[Invocation]):
    return await _protected(state, runtime.context, plan_batches)


async def verify_plan(state: ContextState, runtime: Runtime[Invocation]):
    return await _protected(state, runtime.context, verify_batches)


async def verify_coverage(state: ContextState, runtime: Runtime[Invocation]):
    async def verify(state, ctx, job, policy, digest):
        baseline = await ctx.coverage.read(job, state["baseline_ref"])
        preview = await ctx.selection.store.read(job, state["selection_ref"])
        if (fingerprint(preview) != state["selection_digest"] or preview.request_digest != ctx.expected
                or state["baseline_ref"] != handle("baseline", fingerprint(baseline))):
            raise StaleSnapshot
        plan = None
        if state.get("plan_ref"):
            plan = await ctx.planning.manifests.read(job, state["plan_ref"])
            if plan_key(job, plan) != state["plan_ref"]:
                raise StaleSnapshot
        publication = reconcile(job, baseline, preview, plan)
        key = handle("coverage", fingerprint(publication))
        await ctx.coverage.put(job, key, publication)
        return {"status": "VERIFIED", "coverage_ref": key}
    return await _protected(state, runtime.context, verify)


async def publish_plan(state: ContextState, runtime: Runtime[Invocation]):
    async def publish(state, ctx, job, policy, digest):
        pub = await ctx.coverage.read(job, state["coverage_ref"])
        if state["coverage_ref"] != handle("coverage", fingerprint(pub)):
            raise StaleSnapshot
        await ctx.coverage.publish(job, pub)
        return {"status": pub.status}
    return await _protected(state, runtime.context, publish)


def wait_for_artifact(state: ContextState):
    decision = interrupt({"reason": "PINNED_ARTIFACT_PENDING"})
    if decision != "retry":
        return {"status": "BLOCKED", "blocker": "CANCELLED"}
    return {"status": "RETRY_INPUT", "input_retries": state.get("input_retries", 0) + 1}


def after_verification(state, runtime):
    if state["status"] == "REPACK":
        return "pack"
    if runtime.context.coverage and state["status"] == "READY_FOR_RECONCILIATION":
        return "verify_coverage"
    return END


def after_selection(state, runtime):
    if runtime.context.coverage and state["status"] in ("INCOMPLETE", "PENDING_INPUT", "EMPTY_SCOPE"):
        return "verify_coverage"
    return "pack" if runtime.context.planning and state["status"] == "SELECTED" else END


def after_survey(state, runtime):
    if state["status"] in ("INVENTORIED", "NEXT_WAVE"):
        return "dispatch"
    if (state["status"] in ("INSPECTED", "EMPTY_SCOPE", "PENDING_INPUT", "INCOMPLETE")
            and state["stage"] != "context" and state["surveyed"] == state["source_count"]):
        if (runtime.context.coverage and state.get("input_retries", 0) < 2
                and set(state["issues"]) & {"MISSING", "TRANSIENT"}):
            return "wait_for_artifact"
        return "resolve_profile"
    return END


@dataclass(frozen=True, slots=True, repr=False)
class ContextGraph:
    """Opaque application handle. No public checkpoint selector, update or history API."""
    _compiled: CompiledStateGraph

    def get_input_jsonschema(self):
        return self._compiled.get_input_jsonschema()


def build_context_graph(checkpointer: BaseCheckpointSaver) -> ContextGraph:
    graph = StateGraph(ContextState, context_schema=Invocation,
                       input_schema=ContextInput, output_schema=ContextOutput)
    graph.add_node("validate_scope", validate_scope)
    graph.add_node("bind_snapshot", bind_snapshot)
    graph.add_node("inventory", inventory)
    graph.add_edge(START, "validate_scope")
    graph.add_conditional_edges("validate_scope", lambda state: state["status"],
                                {"AUTHORIZED": "bind_snapshot", "STALE": END, "DENIED": END})
    graph.add_conditional_edges("bind_snapshot", lambda s: "inventory" if s["status"] == "BOUND" else END,
                                {"inventory": "inventory", END: END})
    graph.add_node("dispatch", dispatch)
    graph.add_node("inspect_partition", inspect_partition)
    graph.add_node("reconcile_wave", reconcile_wave)
    graph.add_node("resolve_profile", resolve_profile)
    graph.add_node("collect_candidates", collect_candidates)
    graph.add_node("select", select)
    graph.add_node("wait_for_artifact", wait_for_artifact)
    graph.add_conditional_edges("wait_for_artifact", lambda s: "inventory" if s["status"] == "RETRY_INPUT" else END,
                                ["inventory", END])
    graph.add_conditional_edges("inventory", after_survey, ["dispatch", "resolve_profile", END])
    graph.add_conditional_edges("dispatch", sends, ["inspect_partition"])
    graph.add_edge("inspect_partition", "reconcile_wave")
    graph.add_conditional_edges("reconcile_wave", after_survey, ["dispatch", "resolve_profile", "wait_for_artifact", END])
    graph.add_conditional_edges("resolve_profile", lambda s: "collect_candidates" if s["profile_digest"] else END,
                                ["collect_candidates", END])
    graph.add_conditional_edges("collect_candidates", lambda s: "select" if s["candidate_ref"] else END,
                                ["select", END])
    graph.add_node("pack", pack_node)
    graph.add_node("verify_plan", verify_plan)
    graph.add_conditional_edges("select", after_selection, ["pack", "verify_coverage", END])
    graph.add_conditional_edges("pack", lambda s: "verify_plan" if s["status"] == "PACKED" else END,
                                ["verify_plan", END])
    graph.add_node("verify_coverage", verify_coverage)
    graph.add_node("publish_plan", publish_plan)
    graph.add_conditional_edges("verify_plan", after_verification, ["pack", "verify_coverage", END])
    graph.add_conditional_edges("verify_coverage", lambda s: "publish_plan" if s["status"] == "VERIFIED" else END,
                                ["publish_plan", END])
    graph.add_edge("publish_plan", END)
    return ContextGraph(graph.compile(checkpointer=checkpointer, name="ContextGraph"))


def _version(raw: bytes) -> str:
    import json

    def unique(pairs):
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError("duplicate_field")
        return fields

    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)["schemaVersion"]
    if not isinstance(value, str):
        raise ValueError("invalid_version")
    return value


def thread_id(run_ref: str, expected: str | None) -> str:
    return sha256(f"context.v1:{run_ref}:{expected or 'denied'}".encode()).hexdigest()


@dataclass(frozen=True)
class Resume:
    token: str
    decision: Literal["retry", "cancel"]


def _wait_token(ctx, checkpoint):
    return sha256(f"{ctx.binding.thread}:{checkpoint.interrupts[0].id}".encode()).hexdigest()


async def _durable_run(graph, config, ctx, ref, resume):
    status = await _check(ctx, ref)
    if status != "AUTHORIZED":
        return {"status": status}
    current = Snapshot.model_validate_json(await ctx.portal.read_authorized(ref))
    await ctx.coverage.register(current)
    status = await _check(ctx, ref)
    if status != "AUTHORIZED":
        return {"status": status}
    checkpoint = await graph.aget_state(config)
    previous = checkpoint.values
    if resume is not None:
        if (type(resume) is not Resume or type(resume.decision) is not str
                or resume.decision not in ("retry", "cancel") or type(resume.token) is not str):
            return {"status": "BLOCKED"}
        if not checkpoint.interrupts or resume.token != _wait_token(ctx, checkpoint):
            return {"status": "STALE"}
    payload = {"run_ref": ref}
    if previous:
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        raw = await ctx.portal.read_authorized(ref)
        job = Snapshot.model_validate_json(raw)
        if (sha256(raw).hexdigest() != ctx.expected or previous["run_ref"] != ref
                or job.scopeRef != ctx.binding.scope_ref or job.runRef != ref):
            return {"status": "STALE"}
        if checkpoint.interrupts:
            if not resume:
                return {"status": "WAITING", "resume_token": _wait_token(ctx, checkpoint)}
            await ctx.coverage.register(job, cache_key(resume.token))
            payload = Command(resume=resume.decision)
        elif not checkpoint.next:
            if previous["status"] not in ("COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE"):
                if previous["status"] in ("READY_FOR_RECONCILIATION", "SELECTED"):
                    return {"status": "BLOCKED"}
                return {"status": previous["status"], "blocker": previous.get("blocker")}
            restored = await inventory(previous, Runtime(context=ctx))
            if restored["status"] not in ("INVENTORIED", "EMPTY_SCOPE"):
                return {"status": restored["status"]}
            live = await enumerate_sources(job, ctx.survey.artifacts)
            if handle("baseline", fingerprint(live)) != previous["baseline_ref"]:
                return {"status": "STALE"}
            async def replay(state, ctx, job, policy, digest):
                publication = await ctx.coverage.read(job, state["coverage_ref"])
                if (handle("coverage", fingerprint(publication)) != state["coverage_ref"]
                        or (await ctx.coverage.report(job)).status != publication.status):
                    raise StaleSnapshot
                if state.get("plan_ref"):
                    plan = await ctx.planning.manifests.read(job, state["plan_ref"])
                    if plan.limits != ctx.planning.limits or fingerprint(plan) != publication.assignment.plan_digest:
                        raise StaleSnapshot
                return {"status": publication.status, "plan_ref": publication.assignment.plan_ref}
            return await _protected(previous, ctx, replay)
        else:
            # Ordinary task failure resumes pending tasks with None, never a human decision.
            payload = None
            if "source_count" in previous and "inventory" not in checkpoint.next:
                restored = await inventory(previous, Runtime(context=ctx))
                if restored["status"] not in ("INVENTORIED", "EMPTY_SCOPE"):
                    return {"status": restored["status"]}
                if previous.get("baseline_ref"):
                    live = await enumerate_sources(job, ctx.survey.artifacts)
                    if handle("baseline", fingerprint(live)) != previous["baseline_ref"]:
                        return {"status": "STALE"}
    status = await _check(ctx, ref)
    if status != "AUTHORIZED":
        return {"status": status}
    result = await graph.ainvoke(payload, config, context=ctx, durability="sync")
    if result.get("__interrupt__"):
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        checkpoint = await graph.aget_state(config)
        return {"status": "WAITING", "resume_token": _wait_token(ctx, checkpoint)}
    return result


async def inspect_context(graph: ContextGraph, message: bytes, portal: InventoryPortal):
    """Only the latest authorized v2 status and counters are public."""
    try:
        if type(message) is not bytes or len(message) > 256 or _version(message) != "context.v2":
            return {"status": "BLOCKED"}
        ref = InventoryMessage.model_validate_json(message).runRef
        expected = await _authorized(portal, ref)
        if not expected:
            return {"status": "DENIED"}
        binding = Binding.model_validate(await portal.resolve_run(ref))
        ctx = Invocation(portal, expected, binding)
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        snapshot = await graph._compiled.aget_state({"configurable": {"thread_id": binding.thread}})
        status = await _check(ctx, ref)
        if status != "AUTHORIZED":
            return {"status": status}
        if snapshot.values.get("run_ref") != ref:
            return {"status": "STALE"}
        return {"status": "WAITING" if snapshot.interrupts else snapshot.values.get("status", "BLOCKED"),
                **{k: snapshot.values[k] for k in ("source_count", "surveyed", "selected_count", "package_count")
                   if k in snapshot.values}}
    except StaleSnapshot:
        return {"status": "STALE"}
    except Exception:
        return {"status": "DENIED"}


async def run_context_graph(graph: ContextGraph, message: bytes, portal: Portal, *,
                            store: ArtifactStore | None = None, max_concurrency: int = 3,
                            max_waves: int = MAX_WAVES, selection: SelectionServices | None = None,
                            planning: Planning | None = None, coverage: CoverageStore | None = None,
                            resume: Resume | None = None) -> ContextOutput:
    """Only supported invocation boundary. Every re-entry gets fresh authorization."""
    try:
        if (type(message) is not bytes or len(message) > 256
                or type(max_concurrency) is not int or not 1 <= max_concurrency <= WIDTH
                or type(max_waves) is not int or not 1 <= max_waves <= MAX_WAVES):
            return {"status": "BLOCKED"}
        version = _version(message)
        if ((resume is not None and not coverage) or
                (coverage and (version != "context.v2" or not selection or not planning))):
            return {"status": "BLOCKED"}
        if version not in (VERSION, "context.v2"):
            return {"status": "UNSUPPORTED_VERSION"}
        ref = (InventoryMessage if version == "context.v2" else Message).model_validate_json(message).runRef
    except Exception:
        return {"status": "BLOCKED"}
    try:
        expected = await _authorized(portal, ref)
    except StaleSnapshot:
        return {"status": "STALE"}
    binding = None
    if not expected:
        return {"status": "DENIED"}
    if version == "context.v2":
        try:
            service = cast(InventoryPortal, portal)
            binding = Binding.model_validate(await service.resolve_run(ref))
            if binding.digest != expected:
                return {"status": "STALE"}
            claim = await service.claims.claim(binding)
            if claim != "ACQUIRED":
                return {"status": claim if claim in ("CONFLICT", "IN_PROGRESS") else "BLOCKED"}
        except StaleSnapshot:
            return {"status": "STALE"}
        except PermissionError:
            return {"status": "DENIED"}
        except Exception:
            return {"status": "BLOCKED"}
    try:
        ctx = Invocation(portal, expected, binding, store, max_waves, selection=selection,
                         planning=planning, coverage=coverage)
        config = {"configurable": {"thread_id": binding.thread if binding else thread_id(ref, expected)},
                  "max_concurrency": max_concurrency, "recursion_limit": 24 + 3 * max_waves}
        try:
            if not binding:
                raw = await portal.read_authorized(ref)
                if type(raw) is not bytes or sha256(raw).hexdigest() != expected:
                    return {"status": "STALE"}
            if coverage:
                result = await _durable_run(graph._compiled, config, ctx, ref, resume)
            else:
                status = await _check(ctx, ref) if binding else "AUTHORIZED"
                if status != "AUTHORIZED":
                    result = {"status": status}
                else:
                    result = await graph._compiled.ainvoke({"run_ref": ref}, config, context=ctx)
        except GraphRecursionError:
            result = {"status": "INCOMPLETE"}
        except PermissionError:
            result = {"status": "DENIED"}
        except StaleSnapshot:
            result = {"status": "STALE"}
        except Exception:
            result = {"status": "BLOCKED"}
        if result["status"] not in ("READY_FOR_RECONCILIATION", "COMPLETE_PLAN", "PARTIAL_PLAN") or not result.get("plan_ref"):
            result.pop("plan_ref", None)
        if not planning or not result.get("blocker") or result["status"] != "BLOCKED":
            result.pop("blocker", None)
        if result["status"] in ("BOUND_ONLY", "INSPECTED", "INCOMPLETE", "PENDING_INPUT", "EMPTY_SCOPE",
                                "SELECTED", "READY_FOR_RECONCILIATION", "WAITING", "COMPLETE_PLAN", "PARTIAL_PLAN"):
            status = await _check(ctx, ref)
            if status != "AUTHORIZED":
                result = {"status": status}
    finally:
        if binding:
            try:
                await service.claims.release(binding)
            except Exception:
                result = {"status": "BLOCKED"}
    if selection and binding and result["status"] in ("DENIED", "STALE"):
        selection.cache.purge(binding.scope_ref)
    return result
