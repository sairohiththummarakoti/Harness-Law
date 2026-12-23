# Operating the offline ContextGraph

## Reproduce the local gate

From the checkout root with Node 22.13+ and the Python 3.12 environment described in [shadow integration](integration.md), run the following in PowerShell. Use the installed lockfile dependencies and preprovisioned Python wheels. No cloud account, tracing service or tokenizer download is needed.

```powershell
npm.cmd run test:context-shadow
```

The runner tests the enabled and disabled portal boundary, executes five Python scenarios and builds and imports a dedicated ZIP in isolation. Expect COMPLETE_PLAN for the valid fixture, two located passages and zero processed documents. Treat any nonzero exit as a failed gate. The [handoff](handoff.md) records the complete offline suite and [benchmark results](benchmark-results.md) give the measurement command.

## Start and resume

Use the [ledger and saver setup](coverage.md) in a private directory. Bind both selection.store and planning.manifests to the same ledger used for coverage. Keep the saver open for the whole operation. Supply a trusted portal, ArtifactStore, SelectionServices, Planning and Revisions adapter. Use an immutable config digest, approved policy pin when required, projection and model limits for one authorized assignment. Use a provisioned, supported encoding and measured-v1 framing. Count instructions, task, tools, framing, output and safety separately. See [packing limits](packing.md).

```python
from context_management.graph import Resume, build_context_graph, run_context_graph
from context_management.manager import ContextManager

graph = build_context_graph(saver)
manager = ContextManager(graph, portal, store, selection, planning, revisions,
                         coverage=ledger)

async def invoke(message: bytes, decision: Resume | None = None):
    return await run_context_graph(
        graph, message, portal, store=store, selection=selection,
        planning=planning, coverage=ledger, max_concurrency=3, resume=decision)

async def start(message: bytes):
    return await invoke(message)  # Also for crash recovery without an interrupt.

async def retry(message: bytes, waiting):
    if waiting["status"] != "WAITING":
        raise ValueError("INVALID_RESUME")
    # Only after the host validates the current caller, decision and correlation.
    return await invoke(message, Resume(waiting["resume_token"], "retry"))
```

Use the exact `InventoryMessage` bytes from `buildInventoryJob`. A fresh host must reconstruct authorized dependencies, including the same durable binding and private saver. Never pass a thread ID supplied by a client. Check cancellation before work, after planning and before each delivery or downstream effect. `run_shadow` demonstrates these checks for the local transport. `invoke` alone does not implement host cancellation.

A future parent StateGraph can submit several **already assigned** criterion/stage/revision messages to separate host invocations. Cross a service or clean execution-context boundary so LangGraph cannot implicitly inherit the parent's RunnableConfig, thread, checkpoint namespace, callbacks or state. Construct one manager per request lineage. Let `run_context_graph` derive each thread from the current portal binding. Bound aggregate concurrency outside the planner. Return only scoped result handles, statuses and safe counts to parent state. Never share mutable survey state, projections, receipts or a manager between assignments. No parent scheduler is included.

## Future Prompt Assembler boundary

This example accepts only complete publications. Call `deliver(manager, message, consumer)` after a COMPLETE_PLAN result with a plan reference. `build_context` revalidates completion. The immutable packing status alone cannot establish coverage. The future consumer must measure the exact final serialized input with the pinned tokenizer, including every wrapper. Its overhead accounts for the difference from the package count and retains output and safety reserves. The protocol below is illustrative. It supplies no assembler or provider.

```python
from dataclasses import dataclass
from typing import Literal, Protocol
from context_management.packing import ContextPackage, ContextPlan, Overhead, PackingError

@dataclass(frozen=True)
class MeasuredInput:
    input_tokens: int
    overhead: Overhead

class Consumer(Protocol):
    def measure(self, package: ContextPackage) -> MeasuredInput: ...
    async def consume_once(self, package: ContextPackage, checked: MeasuredInput
                           ) -> Literal["success", "failed"]: ...

def check(package: ContextPackage, consumer: Consumer) -> MeasuredInput:
    measured = consumer.measure(package)
    h = measured.overhead
    if measured.input_tokens != package.tokens + h.total - h.output - h.safety:
        raise PackingError("SIZE_DRIFT")
    return measured

async def deliver(manager: ContextManager, message: bytes,
                  consumer: Consumer) -> ContextPlan:
    plan = await manager.build_context(message)
    report = await manager.coverage_report(message)
    if report.status != "COMPLETE_PLAN":
        raise PackingError("INCOMPLETE")
    reserved = plan.limits.overhead
    required = reserved
    async for package in manager.iter_packages(plan.plan_ref):
        actual = check(package, consumer).overhead
        required = Overhead(**{
            key: max(value, getattr(actual, key))
            for key, value in required.model_dump().items()
        })
    if required != reserved:
        # Return to the host for a fresh coverage check and preflight.
        return await manager.repack(plan.plan_ref, required)

    async for package in manager.iter_packages(plan.plan_ref):
        measured = check(package, consumer)
        h = measured.overhead
        if (package.delivery is None or
                measured.input_tokens + h.output + h.safety > plan.limits.window or
                any(getattr(h, k) > v for k, v in reserved.model_dump().items())):
            raise PackingError("SIZE_DRIFT")
        result = await consumer.consume_once(package, measured)
        await manager.acknowledge(plan.plan_ref, package.delivery, result)
        if result == "failed":
            raise PackingError("BLOCKED")
    return plan
```

The host distinguishes a superseding revision by the returned plan reference and request revision. `Revisions.revise` must atomically retire the old binding and retain the new authorized message for the host. Restart preflight on that message. Cap feedback retries and stop on NO_PROGRESS or oscillation. Never change budgets in place. The first pass creates pending delivery receipts and performs no consumption. The second pass rehydrates one batch at a time. Keep serialization deterministic. The consumer must verify the actual outgoing bytes, current access and cancellation immediately before acting, and deduplicate by the scoped delivery identity. Never log the input. On an ambiguous outcome reconcile with the consumer before retrying. Only a confirmed failure merits a failed acknowledgment. A returned plan alone never establishes consumption. Query `coverage_report` separately.

## Recovery runbook

| Observation | Operator action |
|---|---|
| IN_PROGRESS or CONFLICT | Wait for the active claim or resolve the immutable binding mismatch with the portal. Never edit checkpoint state. |
| WAITING | Check the pinned artifact. One transient retry per protected read is internal. Choose retry or cancel against the active interrupt only. At most two graph retries. A crashed nonce claimant has a 120-second lease. |
| Process lost | Reopen the same private ledger and saver. Reissue the original message without a decision. Pending work resumes and completed publication is compared by digest. |
| PARTIAL_PLAN or EMPTY_SCOPE | Inspect authorized reason counts. Missing pages, unassigned records or failed artifacts require upstream correction. A partial plan may have no usable reference. |
| BLOCKED | Check policy release, framing, counter, evidence size and reserves. Never truncate an indivisible required unit. Repeated unchanged input cannot fix a hard limit. |
| Lost acknowledgment | Reconcile the existing attempt. Retry the identical result on the same receipt. False means it was recorded earlier. A confirmed failed attempt permits a new attempt. |
| STALE, DENIED or cancellation | Stop, discard hydrated content and retire superseded work. Never replay a stale permission or use a cache hit as authority. |

**Replacement walkthrough.** Plan on the original synthetic version. Replace the artifact before hydration. Live lineage checks return STALE even on completed replay. Obtain a newly pinned receipt and portal snapshot with a fresh request binding. Submit the new bytes and verify source versions and coverage again. Never attach replacement bytes to an old source pin.

**Revocation walkthrough.** Withdraw the caller's access or storage consent after planning. Reauthorization must reject further protected reads, deliveries and acknowledgments. Revoke old bindings, purge affected scoped caches and stop downstream work. Previously delivered data cannot be recalled. Restore access only through a fresh portal decision.

**Retention.** Restrict the local ledger and saver to the test host. Their data includes sensitive relationships even without bodies. Runs expire within 24 hours of registration. Stop workers and call `await ledger.purge_expired(saver)` at least daily and before retiring the fixture. Discard both databases and their sidecars together. Opaque expiration tombstones persist until disposal. No physical erasure guarantee or automatic cleanup service exists. See [cache and retention rules](caching.md) and [production prerequisites](integration.md).
