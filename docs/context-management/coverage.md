# Coverage, publication and recovery · Phase 07

**Offline only. Production persistence is blocked.** No approved shared job store, durable saver, distributed run claim or portal adapter is configured here. `durable_saver(path, production=True)` fails startup. The offline SQLite files must be separate from each other and the case store, private to the test harness and on the same host across restarts. A local path cannot provide cross-host recovery.

## Using the existing graph

Supply a fresh authorized portal, reader, projection and planning services on each invocation. The local ledger implements the selection store, manifest store and `CoverageStore` port. The same compiled builder supports existing survey, preview and [packing](packing.md) entry points. Supply the coverage port to enable durable publication. Use the same mode for the lifetime of a request revision.

```python
from dataclasses import replace
from context_management.durable import LocalLedger, durable_saver
from context_management.graph import Resume, build_context_graph, run_context_graph
from context_management.manager import ContextManager

async def run(root, portal, artifacts, selection, planning, revisions, message, decision=None):
    ledger = LocalLedger(root / "ledger.db", portal)
    selection = replace(selection, store=ledger)
    planning = replace(planning, manifests=ledger)
    async with durable_saver(root / "checkpoints.db") as saver:
        graph = build_context_graph(saver)
        manager = ContextManager(graph, portal, artifacts, selection, planning,
                                 revisions, coverage=ledger)
        result = await run_context_graph(graph, message, portal, store=artifacts,
                                         selection=selection, planning=planning,
                                         coverage=ledger, resume=decision)
        if result["status"] in ("COMPLETE_PLAN", "PARTIAL_PLAN", "EMPTY_SCOPE"):
            return result, await manager.coverage_report(message)
        return result, None
```

For WAITING, validate the caller and re-enter with `Resume(result["resume_token"], "retry")` or `"cancel"`. The token derives from the authorized thread and interrupt ID. It conveys no access. Only temporary read failures on pinned conversions can trigger the dedicated interrupt. Two retries are allowed. Repeated unavailability remains outstanding. Cancellation blocks the run. Replacing the snapshot requires a fresh authorized request.

A process failure uses the original message without a decision. The runner reconstructs the protected inventory, checks a stored baseline when available and continues pending tasks with `ainvoke(None, ...)`. A human decision uses `Command(resume=...)`. Completed replay rechecks authorization, current sources, policy, accounting limits and the stored publication. The external publication is inserted once per run and compared by digest on replay. No completion or consumption event is emitted by publication.

## Accounting

- Before candidate filtering, enumerate the entire portal-validated inventory. Keep source/version, original digest, extraction precision, known gaps and opaque unit and passage identifiers. Missing conversions contribute a document even with zero known units. The current adapter provides one canonical passage per normalized unit. The reconciler can group multiple explicitly related fragments under the same unit. File-only readings provide no page-level assurance.
- Confirmed associations determine eligibility per criterion. Other confirmed criteria justify OTHER_CRITERION. Absent assignments remain UNASSIGNED case exceptions. Confirmed identical originals link to a canonical source without erasing obligations. Distinct counts group only verified links among candidates. Missing pages, overlap, unavailable sources and invalid chains cannot produce complete coverage.
- Reconcile the independent manifest with the [selection preview](selection.md) and exact batch membership. Reject unexpected IDs, repeated fragments, mismatched versions and dangling or chained duplicates. COMPLETE_PLAN requires a nonempty eligible passage set, exact scheduling and no unresolved blockers. PARTIAL_PLAN includes diagnostic cases without deliverable packages. EMPTY_SCOPE remains separate. BLOCKED represents invalid or impossible runs.
- `coverage_report(message)` returns document, unit and passage counts, reason counts, candidate and distinct-source counts and consumption status. Dispositions and lifecycle counts can overlap. A parent reaches a positive stage only when every known required fragment has reached it. A failed fragment marks its parent failed. A retry replaces current failure status while retaining earlier attempts in the ledger. Acknowledged consumption never certifies a conclusion.

## Later consumer

With the same authorized services and open saver, use `plan = await manager.build_context(message)` to resolve an available published plan. Its immutable packing status remains READY_FOR_RECONCILIATION. Read the publication status independently before deciding whether partial work is allowed. `manager.iter_packages(plan.plan_ref)` revalidates and hydrates before recording delivery. Each package carries a delivery receipt outside the token-counted content. After actual consumption the consumer calls `await manager.acknowledge(plan.plan_ref, package.delivery, result)` with `"success"` or `"failed"`. No automatic acknowledgment occurs.

The ledger uses a transaction for each attempt transition. It binds the portal run, scope, snapshot, criterion, stage, plan digest, batch ID and attempt. Identical replay returns False. Conflicting outcomes, foreign receipts, superseded attempts and processing before delivery fail. A failed batch receives a new attempt on the next delivery. A pending or successful batch retains its receipt, so consumers must avoid repeating completed work.

The synthetic process test closes the waiting saver, starts a second process, resumes, exits immediately after the external commit, and runs recovery, completed replay and duplicate resume in fresh processes. It checks one publication and zero deliveries. SQLite transactions are local and synchronous in the offline ledger. The managed LangGraph saver is asynchronous. Scope isolation and idempotency still require a production implementation of those ports.
