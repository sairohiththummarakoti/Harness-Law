# Context Management architecture

The planner provides bounded, source-linked evidence for **one authorized assignment**. It ends at publication. An authorized consumer can then read packages and record consumption. The existing Ask, conversion and folder-report workflows do not invoke this planner.

## From upload to package

`lib/evidence-storage.ts` defines the upload layout. The portal case document references an evidence object. The object key is private. `evidence_paths.parse_upload_key` extracts the owner hash and upload identity. `worker.process` serializes document.txt, docling.json and chunks.jsonl through `worker.chunk_records` and `evidence_paths.derived_key`. The test exercises the serializer with simulated conversion and indexing. Live storage still needs a trusted receipt linking the exact original version and hash to the derived version, size and digest of each representation.

`buildInventoryJob` checks current identity, owner or assigned attorney, storage consent, case revision, folder selection, evidence catalog and confirmed associations. `dispatchContextShadow` sends only the actual v2 run envelope when explicitly enabled. `Snapshot`, `Page` and `Binding` are resolved privately. `Artifacts._resolve` and `validate_pin` check current lineage. `decode_outputs` chooses a canonical representation. Structured units, exact text, table headers and known locations stay behind the reader. Missing pages and file-only precision remain explicit.

`collect` projects only approved fields, pinned records, associations and target metadata. `select_context` partitions mandatory, conditional and optional items. `measure` and `pack` account for a shared base in every batch. `verify_batches` independently recounts each complete representation. `reconcile` compares against the original authorized denominator. `LocalLedger.publish` stores the scoped result exactly once per binding and matching digest. `ContextManager.iter_packages` hydrates ordered content only after reauthorization. A claim of legal correctness cannot be inferred from publication or acknowledgment.

```mermaid
sequenceDiagram
    participant P as Portal
    participant S as Private artifact store
    participant W as Existing worker
    participant G as ContextGraph
    participant L as Scoped ledger
    participant C as Authorized consumer
    P->>S: Original upload and catalog identity
    S->>W: Existing conversion event
    W->>S: Serialized conversion outputs
    P->>G: Opaque v2 run bytes
    G->>P: Live authorization, binding and inventory pages
    loop Bounded waves
        G->>S: Resolve pinned originals and derived units
        G->>G: Merge and reconcile partition results
    end
    G->>P: Recheck pins and authorized projection
    G->>L: Baseline, candidates and decisions
    G->>S: Measure and independently verify content
    G->>L: Verify coverage and publish once
    C->>P: Reauthorize current snapshot
    C->>L: Resolve current verified plan
    C->>S: Hydrate one batch and verify digests
    C->>L: Record delivery attempt
    opt Only after actual consumer result
        C->>L: Acknowledge success or failure
    end
```

## Compiled graph

Topology from `build_context_graph` and the compiled `get_graph().draw_mermaid()` output. Solid edges are unconditional. Dotted edges are conditional, including terminal outcomes. LangGraph collapses multiple same-target terminal labels in its drawing. Both stale and denied scope checks terminate.

```mermaid
flowchart TD
    Start([START]) --> validate_scope
    validate_scope -. authorized .-> bind_snapshot
    validate_scope -.-> End([END])
    bind_snapshot -. v2 .-> inventory
    bind_snapshot -.-> End
    inventory -.-> dispatch
    inventory -. empty .-> resolve_profile
    inventory -.-> End
    dispatch -. Send .-> inspect_partition
    inspect_partition --> reconcile_wave
    reconcile_wave -. next wave .-> dispatch
    reconcile_wave -.-> wait_for_artifact
    reconcile_wave -.-> resolve_profile
    reconcile_wave -.-> End
    wait_for_artifact -. retry .-> inventory
    wait_for_artifact -.-> End
    resolve_profile -.-> collect_candidates
    resolve_profile -.-> End
    collect_candidates -.-> select
    collect_candidates -.-> End
    select -.-> pack
    select -. incomplete .-> verify_coverage
    select -.-> End
    pack -.-> verify_plan
    pack -.-> End
    verify_plan -. smaller budget .-> pack
    verify_plan -.-> verify_coverage
    verify_plan -.-> End
    verify_coverage -.-> publish_plan
    verify_coverage -.-> End
    publish_plan --> End
```

Legacy v1 stops at binding. The legacy v2 context stage stops at survey. Selection-only and packing-only integrations stop before durable publication. For the complete path inject all services below. The graph never infers a criterion, chooses an attorney, schedules other agents or calls a model.

## Execution and persistence contracts

- **Thread identity.** The portal scopes the internal run identity by actor/owner, case, run, criterion, stage and request revision. `Binding.key` hashes scope and internal reference. `Binding.thread` includes that key and the digest of the authoritative header. A new authorized header needs a fresh binding. A changed digest for the same claimed key conflicts. Delivery binds the full plan fingerprint. `ContextPlan.logical_digest()` excludes plan handle, repack count and intermediate capacity for parity only. It retains immutable limits and ordered decisions. Never use it as a delivery credential.
- **Runtime injection.** The host supplies the saver at compile time. `Invocation` supplies the portal, binding, expected digest, artifact store, selection and planning services, coverage store and wave cap. `Survey` is invocation-local. Shared immutable computations go through `ScopedCache`. Claims and storage transactions coordinate mutable external state. The current offline adapters are [single-host only](coverage.md).
- **Reducer.** `partition` sorts scoped references by source, using at most four sources per group and a 256 KiB target. An oversized source stands alone. `sends` emits snapshot, wave and partition keys to at most four workers per wave, with a maximum of 50 waves for 200 documents. `merge_results` is keyed, commutative, associative and idempotent for identical replay. Different values at one key produce an absorbing invariant failure. `reconcile_wave` requires the exact current and prior key sets, expected counts and complete cursor progress. No partial success on lost work.
- **Checkpoint allowlist.** Only scoped opaque handles, hashes, criterion/stage codes, counters, partition-local offsets, statuses, fixed reason codes and the compact interrupt reason belong in graph channels. Keep raw profiles, passages, source keys, credentials, grants, policy text, clients, arbitrary exceptions and hydrated packages out of state, Send payloads, writes, traces and logs. `inspect_context` checks the current binding on both sides of inspection. No public checkpoint ID, state patch or arbitrary thread-selection API exists.
- **Limits.** The Stage 05 matrix and optional score cap are configuration defaults. An approved release must match the exact pin and assignment. Mandatory originals cannot be discharged by a summary. The current reader may reread the entire conversion for a passage. File-only material cannot establish a page. The [benchmark](benchmark-results.md) uses synthetic counters. Unknown production encodings or framing block dispatch.

## Side effects and recovery ownership

| Operation | Durable effect | Replay or failure behavior |
|---|---|---|
| Portal authorization and artifact resolution | None in the case | Check current scope, consent, deletion, revision and lineage. Deny or stale on drift. |
| Partition survey | Safe checkpoint writes | Retry a transient read once. Merge identical results. Reject conflicting or missing partitions. |
| Wait node | Interrupt and hashed resume claim | No write before interrupt in that node. Only retry or cancel, at most two retries. |
| Baseline, selection, limits and manifests | Scoped immutable objects | Insert or compare identical bytes. Conflicting pins fail closed. |
| Verify and repack | New draft handles | At most two smaller internal targets. Stop on repeated overflow. External overhead change supersedes the request. |
| Publication | One row per run | Compare full publication digest on retry, including crash after commit. No consumption event. |
| Hydration | Delivery attempt | Check live dependencies and recount first. A pending attempt is reused. Failure permits a fresh attempt. |
| Acknowledgment | Conditional attempt result | Identical replay returns false. Foreign, stale and conflicting results fail. |
| Retirement | Purge objects and checkpoint thread | Stop workers before local cleanup. Keep opaque expiration tombstones. See [retention](caching.md). |

See the [integration guide](integration-guide.md) for operating procedures, typed consumer contract and deployment gaps.
