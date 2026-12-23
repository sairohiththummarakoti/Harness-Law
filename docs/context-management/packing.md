# Context packing · Phase 06

The public facade is `context_management.manager.ContextManager`. Create one per authorized request lineage. Its constructor receives the compiled ContextGraph, inventory portal, artifact store, selection services, planning services and portal revision port. `build_context` accepts only the existing v2 queue bytes. Named stages continue from [selection](selection.md) through `pack → verify_plan` when supplied planning services. Legacy survey and selection-only callers retain their previous stopping points.

## Example

Run with the isolated test environment and `document-pipeline/tests` on the import path. The synthetic fixture supplies all ports, a real compiled StateGraph and a deterministic test counter.

```python
import asyncio
from test_packing import fixture
from context_management.manager import Expansion

async def example():
    fixture_data, manager = fixture(1, 120)
    plan = await manager.build_context(fixture_data.portal.message)
    async for package in manager.iter_packages(plan.plan_ref):
        assert package.tokens == plan.packages[package.index].tokens
    ref = Expansion(plan_ref=plan.plan_ref, item_ref=plan.packages[0].refs[-1])
    original = await manager.expand_reference(ref, remaining_budget=100)
    assert original.label == "passage"
    return plan

plan = asyncio.run(example())
```

Serialized excerpt from the same synthetic build, restricted to the fields shown. The complete plan also stores immutable measured descriptors, request and selection digests, limits and deferrals. Each ordered entry is a batch specification. Only the reader materializes `ContextPackage.fields`.

```json
{
  "schema_version": "context.plan.v1",
  "plan_ref": "ref_3a0764a0ec09ef5ed447ebaf4f38f50d",
  "revision": 1,
  "capacity": 120,
  "attempts": 0,
  "packages": [
    {
      "refs": [
        "ref_51e14c9df7e699bce9e6ca02e290a1fd",
        "ref_a2952f9c7774cac783e1bda1e636cf79",
        "ref_1a64a1d5d1e4649fb80d41bd1e05e2eb"
      ],
      "tokens": 120,
      "reconcile": []
    }
  ],
  "status": "READY_FOR_RECONCILIATION"
}
```

## Accounting contract

- `Limits.capacity` subtracts instructions, task, tool schemas, provider framing, output and safety from the model window once. All inputs are nonnegative integers. `measured-v1` means the trusted caller supplied disjoint measured overhead for that model revision. Reject unknown framing. The caller must enforce the provider's real window and supply only validated accounting settings.
- `OfflineTokenizer` accepts a provisioned tiktoken Encoding. Supported model/version/encoding triples are gpt-4 / 0613 / cl100k_base and gpt-4o / 2024-08-06 / o200k_base. No runtime download, guessed encoding or implicit reuse of a conversion tokenizer. Unknown models require a matching approved counter before planning. Synthetic test costs have no production meaning.
- Count `Content.serialize()` as compact UTF-8 JSON lines, including labels, identity, source coordinates, headers and final newlines. Metadata outside those fields belongs to the manifest. Tokenize the entire concatenation independently for each verified and delivered package. A consumer changing serialization must validate its own final size. `ContextPlan.capacity` is the additive packing target after any retries. The verified content ceiling remains `plan.limits.capacity`.
- Repeat controls, inventory summary and required policy in every package. Schedule other required items once. First fit preserves the supplied deterministic priority order within each pass. Optional starting shares of remaining space are 5% profile, 15% policy, 25% facts, 35% originals, 15% conflicts and 5% prior state. A second pass redistributes unused shares. Focused mode defers overflow with reasons. Exhaustive mode opens additional batches, promotes all offered passages and blocks outstanding assigned originals. If a stage such as drafting supplies no passage, a reference alone cannot discharge exhaustive coverage.
- Group metadata comes from the trusted projection. Keep source-linked competing records with their originals, and C06 byline, identifier and publication units together per source. Whole normalized tables retain headers. Explicit larger groups may split at canonical units or between intact source bundles, carrying a shared reconciliation reference. Unknown boundaries and indivisible oversized units block when required. No inferred sentence cuts. Repeated identical IDs are losslessly removed. Independent corroboration retains separate references.
- The payload port reauthorizes structured reads and verifies immutable provenance. Only approved, shorter summaries of optional ungrouped prior state in focused mode are eligible. Expansion always reads the full pinned item, checks live authorization and remaining content budget. Summaries cannot discharge original obligations.

## Verification and revisions

`Manifests.put` must be atomic and put-if-identical for the scoped key. Pin one set of limits per authorized request digest. Store draft and verified manifests under deterministic handles. Verify by rereading the selected data and recounting each package. Each overflow reduces the additive target by its measured excess. Repeated identical overflow blocks with NO_PROGRESS. Two internal repacks are the maximum. No item bodies, reader clients or access grants enter graph state.

`await manager.repack(plan.plan_ref, actual_overhead)` expects a complete replacement `Overhead`. The revision port must atomically invalidate the old run, preserve audit metadata and return a fresh portal message bound to a higher request revision. The facade checks assignment and inventory pins, runs a new thread and does not transfer any completion state. A failed superseding request leaves the old delivery token invalid.

`PackingError.code` reports a safe terminal reason. The reader checks the current run, manifest, policy and pinned conversion, then verifies exact field and package counts before yielding each package. It keeps only the current batch and transient conversion reads in memory. The Phase 04 reader may decode the same conversion repeatedly. READY_FOR_RECONCILIATION carries no authorization to dispatch or generate.
