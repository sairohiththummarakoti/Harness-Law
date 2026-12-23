# Context Management walkthrough

Harness Law uses the name **Phase 1 Context Management** for one subsystem delivered in ten numbered steps. The [handoff](handoff.md) records them newest first. This guide follows build order. The phase attribution comes from that record and the numbered requests. The files are cumulative and the checkout does not contain ten separate implementation commits.

**What the caller gets.** Given one authorized case snapshot, criterion, stage and request revision, the planner produces an ordered plan of evidence packages and a separate coverage report when coverage is enabled. A consumer retrieves one package at a time. The planner neither decides whether the applicant meets a criterion nor writes a petition. It makes no model call. The existing Ask and folder-report paths operate independently.

**Where to start.** Read [manager.py](../../document-pipeline/src/context_management/manager.py) for the caller's view, [graph.py](../../document-pipeline/src/context_management/graph.py) for execution order and [the architecture diagrams](architecture.md) for the interactions. The portal owns access. Python owns planning. LangGraph coordinates the steps, while ordinary Python functions decide what to select, measure and schedule.

## Follow one assignment

Suppose a reviewer requests an authorship assessment (C06). The case includes a paper, a publisher record showing a different year, a second upload of the same paper and an unrelated award.

1. The portal checks access and captures the whole authorized inventory. It supplies confirmed associations. The planner does not infer authorship from a filename.
2. The Python reader checks that each usable conversion belongs to the exact original version. It identifies passages by source, version and position. The second upload keeps its own identity even if its bytes match.
3. The selector uses supplied targets such as the byline and publication identifier. Both competing years must survive if supplied as material conflicting records. Assessment also requires a pinned approved policy. A missing release blocks the run.
4. The packer repeats the necessary instructions represented by controls, inventory summary and policy in each batch. It reserves separate space for the consumer's prompt and output. It keeps related authorship evidence together.
5. Coverage still accounts for the award and any unavailable originals. A focused plan may contain every targeted passage yet leave other passages unscheduled. The consumer checks the report before using the plan.
6. If the paper is replaced after batch one, the old iterator must stop when its dependencies change. The portal issues a new authorized snapshot. Revoking the attorney's assignment denies further reads. Already delivered bytes cannot be recalled.

This is an illustrative trace. The executable phase 09 fixture uses C04 judging. The phase 10 benchmark uses C06 authorship and C01 awards.

## 01 · Audit the existing evidence pipeline

[Original request](../../01-audit.txt) · [Design](ingestion-contract.md)

**Asked for.** Trace uploads, permissions, conversion, retrieval and existing consumers. Identify a safe point for a graph to read evidence.

**Built.** Documentation only. The ingestion contract records the existing behavior and [graph-design.md](graph-design.md) proposes the boundaries. The latter is a design document. Use the compiled diagram in [architecture.md](architecture.md) for the final topology.

- [evidence-storage.ts](../../lib/evidence-storage.ts) defines original object layout. [evidence-repository.ts](../../lib/evidence-repository.ts) handles portal evidence records.
- [evidence_paths.py](../../document-pipeline/src/evidence_paths.py) parses upload identities and derives output paths. [worker.py](../../document-pipeline/src/worker.py) runs conversion and serializes chunks through `chunk_records`.
- The audit identified a gap. A successful conversion or search result alone cannot prove which immutable original supplied a passage. This explains the receipt checks added in step 04.

## 02 · Define the contract and compile the first graph

[Original request](../../02-contract.txt) · [Design](contract-v1.md) · [context-contract.test.ts](../../tests/context-contract.test.ts) · [test_context.py](../../document-pipeline/tests/test_context.py)

**Asked for.** Make TypeScript and Python agree on a minimal job and prove that a real asynchronous StateGraph can bind an authorized request.

**Built.** The public message carries only `schemaVersion` and an opaque `runRef`. A private resolver supplies the snapshot. The v1 single-source path validates scope, binds the snapshot and stops at `BOUND_ONLY`.

- [contract.ts](../../lib/context-management/contract.ts) defines Zod validation and `serializeContextJob`. [contract.py](../../document-pipeline/src/context_management/contract.py) defines the matching Pydantic message, request, source, locator, selection and policy types.
- [models.py](../../document-pipeline/src/context_management/models.py) defines early item, issue, budget, package and plan schemas. The later operational `ContextPlan` and `ContextPackage` live in packing.py. [__init__.py](../../document-pipeline/src/context_management/__init__.py) marks the package without starting AWS clients.
- [graph.py](../../document-pipeline/src/context_management/graph.py) introduced input, state, output, runtime dependencies, `validate_scope`, `bind_snapshot`, `build_context_graph` and `run_context_graph`. Later steps extend this same graph.
- [requirements-context.txt](../../document-pipeline/requirements-context.txt) isolates planner dependencies. [requirements-dev.txt](../../document-pipeline/requirements-dev.txt) includes them for testing. Shared [valid](../../document-pipeline/tests/fixtures/context-v1.json) and [invalid](../../document-pipeline/tests/fixtures/context-invalid.json) examples check the boundary.

## 03 · Build a case inventory

[Original request](../../03-inventory.txt) · [Design](inventory-v2.md) · [context-inventory.test.ts](../../tests/context-inventory.test.ts) · [test_inventory.py](../../document-pipeline/tests/test_inventory.py)

**Asked for.** Expand a single source into a stable, paged list of up to 200 authorized originals, including unresolved material.

**Built.** [contract.ts](../../lib/context-management/contract.ts) adds v2 assignment, snapshot, observation and receipt schemas. The job still sends only the two message fields. The inventory stays private.

- [inventory.ts](../../lib/context-management/inventory.ts) implements `buildInventoryJob`, `resolveRun`, `readAuthorized` and `readPage`. It checks the owner or active assigned attorney, consent, case revision, folder descendants, current attachments, catalog ownership and deletion. An administrator role alone grants no exception. Two sorted scans must agree. A confirmed assignment identifies relevance only.
- [inventory.py](../../document-pipeline/src/context_management/inventory.py) defines `Snapshot`, `InventoryItem`, `Page`, `Binding` and run claims. The binding separates one request's checkpoint thread from another. The graph adds `inventory` and verifies counts and digests. A conflicting claim prevents reuse of the same run for changed inputs.
- [context-portal.ts](../../tests/fixtures/context-portal.ts) and [context-v2.json](../../document-pipeline/tests/fixtures/context-v2.json) exercise the cross-language boundary.

## 04 · Read and inspect processed artifacts

[Original request](../../04-artifacts.txt) · [Design](artifact-survey.md) · [test_artifacts.py](../../document-pipeline/tests/test_artifacts.py) · [test_survey.py](../../document-pipeline/tests/test_survey.py)

**Asked for.** Reuse the worker's existing outputs, preserve source locations and inspect many documents safely.

**Built.** An inventory item now has to pass a second check before it can supply text.

- [artifacts.py](../../document-pipeline/src/context_management/artifacts.py) connects a `SourcePin` to a `Receipt` and its output versions, lengths and hashes. `FixtureReader` and `S3Reader` read pinned inputs. Missing proof yields `UNVERIFIABLE`. Changed bindings can yield `STALE`, and unauthorized reads yield `DENIED`.
- [units.py](../../document-pipeline/src/context_management/units.py) validates pinned views and chooses one canonical representation in order of preference, Docling blocks and tables, file-level Markdown, then JSONL chunks. Multiple views of one original cannot count as multiple witnesses. A malformed pinned view fails validation. File-only text gets no invented page number.
- [survey.py](../../document-pipeline/src/context_management/survey.py) partitions sources into groups of up to four with a 256 KiB target. The graph dispatches up to four groups per wave. `merge_results` accepts identical replay, rejects disagreement and ignores completion order. `reconcile_wave` detects missing work. Checkpoints contain counts, digests and local offsets, while text stays behind authorized readers.

## 05 · Select evidence for a criterion and stage

[Original request](../../05-selection.txt) · [Design](selection.md) · [test_selection.py](../../document-pipeline/tests/test_selection.py)

**Asked for.** Choose relevant context deterministically while preserving mandatory, adverse and competing evidence.

**Built.** The graph adds `resolve_profile → collect_candidates → select`. TypeScript and Python accept eight planning stages alongside the earlier survey path.

- [candidates.py](../../document-pipeline/src/context_management/candidates.py) gathers authorized profile fields, reviewed records, passage targets, supplied associations and approved policy references. It records versions and digests. Search hits, predictions, generated reports and embedded document instructions cannot authorize or verify an item.
- [selection.py](../../document-pipeline/src/context_management/selection.py) defines the ten criterion profiles, stage rules, scoring and `select_context`. Mandatory items survive low scores. Profile matches are conditional. Other eligible items rank by relevance, independence and recency with default weights 50/30/20. Stable IDs resolve ties. The default optional cap is 12.
- The preview records decisions, reasons and source obligations before token budgeting. The graph stores a handle. Artifacts now expose original hashes for duplicate links, and survey results identify unavailable sources through local positions.

| Stage | Primary required material when present | Approved policy required |
|---|---|---|
| evidence_review | Original passages | No |
| assessment | Reviewed facts | Yes |
| conflict_resolution | Conflicts and competing records | No |
| claim_generation | Reviewed facts and limitations | Yes |
| drafting | Approved claims and exhibit links | No |
| validation | Independent originals and approved claims | Yes |
| repair | Errors and affected records | Yes |
| incremental_regeneration | Feedback and changed dependencies | No |

These are configurable planning rules. The stage name describes the future consumer's task. No drafting, classification or adjudication runs here.

## 06 · Fit selected evidence into verified packages

[Original request](../../06-packing.txt) · [Design](packing.md) · [test_packing.py](../../document-pipeline/tests/test_packing.py)

**Asked for.** Turn selected items into ordered packages within the consumer's actual context window, with a way to request more detail or revise overhead.

**Built.** The graph adds `pack → verify_plan`. The manager returns a plan containing references and scheduling decisions. Package bodies are resolved later.

- [packing.py](../../document-pipeline/src/context_management/packing.py) defines `Overhead`, `Limits`, `OfflineTokenizer`, `pack`, `ContextPlan` and `ContextPackage`. The content capacity equals the window minus instructions, task, tools, framing, output and safety reserves. For a 32,000-unit window with 2,000 reserved, 30,000 remain for all serialized context including repeated material.
- [planning.py](../../document-pipeline/src/context_management/planning.py) measures descriptors, builds manifests, hydrates content and recounts the full serialized JSON lines. Adding individual counts can differ from counting the combined string. Overflow allows at most two smaller internal packing attempts. Repeated identical overflow stops with `NO_PROGRESS`.
- [manager.py](../../document-pipeline/src/context_management/manager.py) exposes `build_context`, `iter_packages`, `expand_reference` and `repack`. A change to the caller's actual overhead requires a fresh authorized request revision. The old delivery handle becomes invalid.
- Focused mode can defer optional material with reasons. Exhaustive mode opens further batches for all offered passages and blocks outstanding assigned originals. Related evidence and table headers stay together. An indivisible required item that cannot fit blocks with `ITEM_TOO_LARGE`. A summary cannot satisfy an original-source obligation.

## 07 · Account for omissions, publication and consumption

[Original request](../../07-coverage.txt) · [Design](coverage.md) · [test_coverage.py](../../document-pipeline/tests/test_coverage.py)

**Asked for.** Prove what the plan covers against the inventory that existed before filtering. Recover from interruptions without silently losing or double-counting work.

**Built.** The graph gains `wait_for_artifact`, `verify_coverage` and `publish_plan`. An interrupted run can retry or cancel. Retries are bounded and require live authorization.

- [coverage.py](../../document-pipeline/src/context_management/coverage.py) builds an independent baseline with `enumerate_sources`. `reconcile` compares documents, units and passages with the schedule. Even a document with zero extracted units remains visible. Missing pages, unassigned evidence, reference-only items and deferrals can appear in the report. A source assigned to two criteria creates separate obligations.
- [durable.py](../../document-pipeline/src/context_management/durable.py) provides `LocalLedger` and `durable_saver`. Separate local SQLite stores retain application records and LangGraph checkpoints across restarts. Publication is idempotent for the same binding and digest. A conflicting publication fails.
- [manager.py](../../document-pipeline/src/context_management/manager.py) adds `coverage_report` and `acknowledge`. [packing.py](../../document-pipeline/src/context_management/packing.py) adds delivery metadata. Reading a package records an attempt. A pending attempt can be reused, a failed one retried and an identical acknowledgment replayed without adding another success.

| Result | What it establishes |
|---|---|
| `EMPTY_SCOPE` | There were no in-scope sources. |
| `PARTIAL_PLAN` | Some obligations or gaps remain. Inspect the reasons. |
| `COMPLETE_PLAN` | The required planning coverage checks passed. Consumption is separate. |
| Successful acknowledgment | The consumer reported success for a specific delivery attempt. This says nothing about legal sufficiency. |

## 08 · Reuse work safely and invalidate stale results

[Original request](../../08-caching.txt) · [Design](caching.md) · [test_caching.py](../../document-pipeline/tests/test_caching.py)

**Asked for.** Avoid repeating unchanged computations while preventing reuse across users, case revisions or revoked permissions.

**Built.** [cache.py](../../document-pipeline/src/context_management/cache.py) adds `ScopedCache`, `selection_key` and `cost_key`. Defaults are 256 entries, 4 MiB of serialized values and a five-minute absolute lifetime. Least recently used entries are evicted first.

- Candidates and selection depend on the full authorized snapshot, assignment, projections, policy, configuration and budget. Adding an award can invalidate even an empty authorship selection. Unchanged passage measurements may still be reused if the scoped source, receipt, text, representation and tokenizer match.
- Artifacts expose receipt digests. Planning reuses measurements. Packing binds a dependency digest. Verification and delivery still read and recount the actual package. Cache hits save local work and do not reduce the amount a model would receive automatically.
- [graph.py](../../document-pipeline/src/context_management/graph.py) adds the protected `ContextGraph` wrapper and `inspect_context`. The manager rechecks live dependencies. The ledger adds registration, transactional resume claims and expiry cleanup. No raw passages, applicant fields, credentials, grants or policy text belong in checkpoints or the application cache.

## 09 · Connect TypeScript and Python in an opt-in local run

[Original request](../../09-integration.txt) · [Design](integration.md) · [context-shadow.test.ts](../../tests/context-shadow.test.ts) · [test_shadow.py](../../document-pipeline/tests/test_shadow.py)

**Asked for.** Exercise one complete invocation without changing production routing, Ask, uploads or folder reports.

**Built.** A disabled-by-default shadow path. From the repository root, run `npm.cmd run test:context-shadow` in the [prepared environment](integration.md). The shadow verifier checks packages without acknowledging downstream processing.

- [shadow.ts](../../lib/context-management/shadow.ts) dispatches the real v2 bytes only when explicitly enabled. [shadow-portal.ts](../../tests/fixtures/shadow-portal.ts) keeps the TypeScript resolver available while Python makes protected reads.
- [shadow.py](../../document-pipeline/src/context_management/shadow.py) implements `run_shadow`, local controls and limited diagnostics. It uses the compiled graph and shares the manager's plan acceptance logic. Real worker serialization runs against synthetic conversion, storage and identity fixtures.
- [package.json](../../package.json) exposes [check-context-shadow.mjs](../../scripts/check-context-shadow.mjs). [build_context_zip.py](../../document-pipeline/scripts/build_context_zip.py) builds and smoke-tests a dedicated local runtime. [.dockerignore](../../document-pipeline/.dockerignore) keeps context-only code out of the existing conversion build.

## 10 · Verify correctness, recovery and resource use

[Original request](../../10-verification.txt) · [Design](benchmark-results.md) · [test_verification.py](../../document-pipeline/tests/test_verification.py)

**Asked for.** Compare strategies on reproducible 60- and 200-document cases, exercise failures, measure graph overhead and document the integration boundary.

**Built.** [context_benchmark.py](../../document-pipeline/tests/context_benchmark.py) supplies independent expected evidence IDs, a sequential reference and a compiled graph driver. [benchmark.json](benchmark.json) contains the measurements. Tests cover order variation, replay, conflicting results, worker recovery, lost acknowledgments, late denial, privacy and exhaustive source checks.

- [packing.py](../../document-pipeline/src/context_management/packing.py) adds `ContextPlan.logical_digest()` to compare equivalent decisions across schedules. It excludes operational details such as intermediate capacity and retry count. Delivery still requires the full fingerprint.
- [The pipeline workflow](../../.github/workflows/document-pipeline-aws.yml) adds Node 22 and locked dependencies for cross-runtime tests. The conversion build excludes benchmark and verification files. [architecture.md](architecture.md), [integration-guide.md](integration-guide.md) and [benchmark-results.md](benchmark-results.md) capture the final design, consumer example and results.

For the **200-document C06 assessment at 32k**, the benchmark recorded the following totals across all batches. These are synthetic UTF-8 byte counts including repeated input and input overhead. They cannot predict a provider invoice.

| Strategy | Batches | Total input units |
|---|---:|---:|
| Every authorized unit | 10 | 280,709 |
| Every unit in assigned documents | 4 | 120,263 |
| Targeted passages | 2 | 55,575 |
| Targeted passages with compact serialization and caching | 2 | 52,827 |

Compact serialization removes default and null metadata while preserving source text. The cache affects computation. Across 80 strategy cases at 8k through 128k, 25 fit one request, 45 needed several and 10 were blocked. Every feasible case retained the required IDs and both conflicting years. Optional annexes remained outstanding in focused runs. Separate exhaustive tests reached complete plans for both corpus sizes. Increasing concurrency did not consistently reduce latency.

## What remains before production

The [phase checklist and command history](handoff.md) record 494 offline Node tests and 350 Python tests passing across the broader suites. The live Firebase test and hosted workflow were outside those local results. All ten local gates passed. Production execution remains blocked.

1. The ingestion producer must bind each original version and hash to one immutable completion receipt containing the exact derived versions, lengths, hashes and extraction status. The current worker writes outputs separately.
2. The production host must provide current authorization, revision and receipt resolvers, trusted data projections, approved policy releases, model-specific counting and measured framing.
3. Shared durable storage, distributed run claims, retention and a consumer that can safely deduplicate delivery are needed across workers. The local SQLite adapters cover a single host.
4. The future Prompt Assembler should call `build_context(message)`, inspect `coverage_report(message)`, then stream `iter_packages(plan.plan_ref)`. It must measure its final serialized request, use `repack` if overhead changes and call `acknowledge` only after a real result. See the [typed example](integration-guide.md). A future parent graph supplies assignments and keeps a separate planning thread per binding. Neither consumer nor parent is implemented here.
