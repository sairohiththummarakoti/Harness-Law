# Phase 01 · Async ContextGraph design

**Scope.** One authorized snapshot, one criterion, one stage and one request revision per planning thread. Return a checked plan reference or an explicit non-success status. Use the [ingestion contract](ingestion-contract.md) for field authority. Nothing in this document implements or enables a service.

## Runtime evidence and dependency decisions

| Dependency or boundary | Evidence | Decision and open dependency |
|---|---|---|
| Python runtime | `.github/workflows/document-pipeline-aws.yml` test job uses Ubuntu and 3.12. `document-pipeline/docker/Dockerfile` uses Lambda Python 3.12. `scripts/build_ask_zip.sh` and `scripts/build_indexer_zip.sh` target CPython 3.12 manylinux2014 x86_64. | Use 3.12. No other minor tested by this pipeline or repository-wide Python support matrix found. [LangGraph distribution metadata](https://pypi.org/project/langgraph/) currently lists Python ≥3.11. Check exact dependency resolution on 3.12 before pinning. |
| Existing build | Within `document-pipeline/`, `requirements-dev.txt` specifies docling-core[chunking-openai] 2.108.0, huggingface-hub, pdfplumber, pymupdf 2.2, fpdf2, pytest, boto3, opensearch-py ≥2.4, requests. Docker installs torch 2.15.0 CPU, torchvision, docling 2.154.0, core 2.108.0, docling-ibm-models 4.0.5, tiktoken, pdfplumber, pymupdf 2.2, boto3, opensearch-py ≥2.4 and <4, requests, fpdf2. | Declared build dependencies, no deployed inventory verified. No LangGraph or saver declared. Local default Python 3.14.7 has pytest 9.1.1 and pytest-asyncio 1.4.0, lacks boto3 and LangGraph. No Python lock found for pipeline. |
| Isolation | `buildspec.yml` builds/pushes ECR. Docker copies src, selected distill modules, tests and baked models/encoding, runs tests/selftest_build.py. Default pdf_to_text.handler. CI updates same image for PDF, chunker and worker with handler overrides. Ask zip includes ask_api, rag_answer, rag_store, settings, vector_s3 and newer boto3. Indexer zip includes indexer, rag_store, settings, no vector_s3 despite default backend. | A lazy import alone still ships packages in the shared image. Use a separate context-only artifact and requirements, explicitly include only the future context package and needed pure helpers such as `src/evidence_paths.py`. No imports from worker or harness_job, which create AWS clients at module scope. No dependency changes for unrelated functions. Verify indexer packaging separately before relying on it. |
| Orchestration | [Python Graph API](https://docs.langchain.com/oss/python/langgraph/graph-api) and [persistence](https://docs.langchain.com/oss/python/langgraph/persistence). Existing `src/worker.py` handler is synchronous. `worker/index.ts` fetch and scheduled waitUntil run on Cloudflare, not a Python event loop. | Proposed `document-pipeline/src/context_management/` owns the only graph builder and async entry. Install langgraph in the dedicated build. Compile StateGraph with a saver. Await ainvoke from an async parent or run one asyncio.run at the synchronous context Lambda boundary, opening and closing async resources on that loop. No supervisor, model, LangSmith, retrieval, or fallback planner. |
| Local persistence | [LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers) lists InMemorySaver and AsyncSqliteSaver. | Use bundled InMemorySaver for small tests. Separate langgraph-checkpoint-sqlite with its async SQLite dependency on a temporary file for restart tests, one local writer. No cross-worker recovery from Lambda /tmp. |
| Durable option | Same [saver reference](https://docs.langchain.com/oss/python/langgraph/checkpointers) supports AsyncPostgresSaver from langgraph-checkpoint-postgres. `db/schema.ts` and `lib/evidence-d1.ts` implement portal records. Docker sets HOME=/tmp. S3 holds artifacts, SQS delivers notifications. | If durable execution is approved, provision a separate managed PostgreSQL database, async driver/pool, restricted network and credentials, migration setup, retention, encryption and backup policy. No such service, shared filesystem or D1 saver established. Until provisioned, cross-worker resume is blocked. D1 retains exclusive case authority. No evidence replica. |
| Counting and reads | `src/chunker.py` get_tokenizer and `src/settings.py` TOKEN_ENCODING, `src/worker.py` S3 access, `lib/evidence-repository.ts` and `lib/account-consent.ts`. | Use stdlib JSON, hashing, asyncio and deterministic pure functions. Use tiktoken with pinned offline encoding assets for an explicitly matching budget only. No tokenizer download at runtime. Use injected fake ports offline. A deployed reader would need scoped portal revalidation, pinned S3 reads via boto3 with bounded off-loop I/O, approved budget/encoding and conversion receipts. All live bindings remain unverified. |

### Existing execution constraints

- `document-pipeline/DEPLOY.md` describes S3 users/ → SQS → evidence-worker with worker.handler, 3,008 MB memory, 2,048 MB ephemeral disk, 900 s timeout, visibility 3,600 s, batch 1, maximum concurrency 5, ReportBatchItemFailures. Ask is documented at 60 s, indexer 300 s. These are deployment examples. Actual event filters, redrive count, DLQ, reserved concurrency, IAM and persistent mounts are unknown. CI cancels superseded workflow runs by ref, independent of runtime cancellation.
- `worker.handler` loops messages and returns failed message IDs on process exceptions. No uploaded-object cancellation protocol. Existing conversion uses synchronous RequestResponse copies with 10 s connect, 900 s read, zero SDK retries (`lambda_client`). `parallel_convert.run` uses up to four groups by default, typical five pages or one OCR page per group, local retry after a 10 s hedge following local work. `textract_pages` defaults to four threads, embeddings to eight. These existing conversion activities remain outside the planner.
- `harness_job.run` is synchronous, with 16 folder-read threads, default eight report workers, adaptive S3 retries configured with max_attempts 8. Optional writer requires over 150 s remaining. Checks .cancel between work, marker errors treated as no stop. Caught failures update index and return, so ordinary report failures do not cause queue retry. Hard timeout can bypass cleanup. No reuse of this status file as a checkpoint.
- `lib/integrations/processor.ts` processDueJobs defaults to ten jobs, selects up to 20 due cases, processJob renews a ten-minute lease. `domain.ts` job defaults to three attempts. Retryable failures back off from five seconds capped at 300. Canceled leases reject late output. These controls belong to v1 only.

## Boundary and control flow

```text
Future parent harness owns assignments and accepts only validated plan handles
  │ one assignment and fresh portal authorization outside graph
  ▼
ContextGraph (one compiled child, one thread)
  START → validate_scope → bind_snapshot → inventory → dispatch
                                                       │
                           fan-out 1 · bounded source partitions via Send
                                                       ▼
                                             inspect_partition × N
                                                       │ barrier
                                                       ▼
                                             reconcile_wave ── next wave → dispatch
                                                       │ complete
                                                       ▼
                                            select → pack → verify_plan
                                                       ▲        │
                                                       └ repack ┤
                                                                ▼
                                                             publish → END
  any protected step → denied / stale / blocked / cancelled → END
  pending input or time reserve → waiting → pause → authorized resume
  ▲
  └ result handle to parent only after guarded delivery
Future parent only · fan-out 2 to specialists, outside this graph and absent here
```

**Entry discipline.** Before any checkpoint lookup or resume, authenticate the caller and worker at the portal. Verify current owner or an explicitly supported active assignment, personal case, consent, request entitlement and cancellation. Start with owner-only access. Compare the immutable request binding and current revision to the expected snapshot. Resolve a random scoped thread handle server-side, never from caller choice alone. A changed snapshot, criterion, stage or request revision needs a fresh thread. Serialize invocations per thread with a fenced lease. Rebuild execution dependencies on every invocation. Resuming after a crash can skip earlier nodes, so every protected read and delivery must independently check the live binding. No original permission survives replay.

**Persistence boundary.** Only opaque scoped refs, digests, bounded counters, statuses and fixed reason codes may enter graph input/output, configurable thread metadata, reducers, Send arguments, pending writes, interrupt payloads, retries and errors. Keep actor IDs, filenames, source keys, applicant data, text, policy, raw manifests, URLs, client objects, secrets and grants out. Inject services outside serializable state. Fetch content afresh into ephemeral local memory through guarded ports. Resolve handles by pinned identity or recompute after restart. Never rely on a warm cache. Disable body/debug tracing. Catch provider and validation exceptions at adapters and emit only enumerated failures without exception chains or raw log payloads. Inspect persisted tasks as well as final state.

### Proposed logical channels

Names describe design roles only. No public schema exists. Each row reads the scoped request binding. Single writers own all channels except the partition reducer.

| Node | Reads | Writes | Guard or error |
|---|---|---|---|
| validate_scope | request ref, binding digest | scope ref, status | Live access and request checks. Denied, cancelled or stale. |
| bind_snapshot | scope ref, expected digest | snapshot ref and digest, budget and release digests | Recompute portal pins. Changed revision stale, unavailable required release blocked. |
| inventory | snapshot ref/digest | inventory ref/digest, source and partition counts, cursor count | Current attachment and association join. Missing proof blocked, pending receipt waiting, empty scope explicit. |
| dispatch | inventory ref, cursor, wave count | wave count, expected partition-set digest and count, partition refs via Send | Deterministic bounded slice. No empty Send loop. Enforce deadline and cap. |
| inspect_partition | snapshot and partition refs, wave number | keyed result ref, digest, counts, status/reason | Recheck access, artifact versions, JSONL shape, coverage and variants. Drift stale, partial blocked, transient retry. |
| reconcile_wave | expected digest/count, keyed results | reconciled digest, cursor, aggregate counts, status | Barrier compares exact partition set. Conflict blocked, missing pending waiting. Next wave only with progress. |
| select | snapshot, inventory and reconciled digests | ordered selection ref/digest, candidate count | Pure stable selection from revalidated pinned candidates. No eligible support blocked. |
| pack | selection ref, budget digest, repack count | plan ref/digest, exact token and omission counts | Pure packing over transient content. Unknown encoding or impossible required minimum blocked. |
| verify_plan | plan and snapshot refs/digests, counts | verification digest, status, repack count | Independently resolve and recount complete serialization, validate citation precision, release, coverage and live scope. Overflow may repack, drift stale. |
| publish | verified plan ref/digest and request binding | delivery receipt ref, final status | Portal conditional idempotent delivery under latest authority and lease. Reject revoked or changed state. Ambiguous acknowledgement requires receipt reconciliation. |

**Determinism and bounds.** Pin ordering, tokenizer, wrappers, budget and policy versions in the binding. Sort by stable source and chunk coordinates for tie breaks. Deduplicate identical pinned passages without collapsing different versions. A reducer keyed by wave and partition ref must merge identical replays idempotently, preserve conflicts independent of arrival order and never sum duplicate counts. Reconstruct protected inputs from pins for pure selection, counting and packing. Count the final serialized form including separators and reserved capacity. Never clip a required citation to fit.

For a first offline test use at most four partitions per wave, one source per partition and at most 50 waves for 200 attachments. Require exact count reconciliation before selection. Allow one smaller repack with strictly fewer optional items, then block. Bound transient reads to three total attempts per operation across resumes with backoff and a shared deadline. Persist attempt and wait counters or enforce them in the external request ledger so crashes cannot reset budgets. Set a finite recursion limit sized for the wave cap. Reserve time to checkpoint and stop issuing reads before the invocation deadline. These are proposed test bounds, independent of AWS settings.

| Outcome | Conditional edge and replay rule |
|---|---|
| Transient timeout/throttle | Retry same pinned read within budget after live authorization. Never retry unknown publication blindly. Query by scoped request binding and plan digest first. |
| Waiting | Interrupt with safe code only for genuinely pending input or insufficient remaining time. Outside wrapper reauthorizes before resume, validates current snapshot and reacquires lease. Re-enter validation before more work. At most two waits and a fixed request expiry, then blocked. No busy polling. |
| Stale | Revision, membership, source, generation, policy or budget drift ends this thread. Require newly authorized snapshot. |
| Denied or cancelled | Stop outstanding work, discard late results, suppress delivery even on a cached success. Terminal for this request. |
| Blocked | Invalid joins, unprovable lineage, inconsistent duplicates, missing required coverage, unsupported tokenizer or exhausted bounds end this attempt. Correct prerequisites before a fresh request. No partial success. |

## Offline execution and test gate for a later phase

No existing ContextGraph or monolithic context planner found under pipeline src. Preserve `worker.process`, `harness_job.run`, Ask and v1 contracts. Introduce only one isolated builder and async entry. A parent must call that compiled entry. Reuse path parsing and serialized artifact semantics. Do not migrate report generation, indexing or v1 jobs into graph nodes.

Use CPython 3.12 in an isolated environment with pinned graph, local saver and encoding assets, synthetic portal and object adapters, a fake clock and denied network. Exercise the real compiled graph via ainvoke with a fresh temporary SQLite file, then close and reopen across processes. Independently unit-test the pure functions. No AWS, model, applicant data or LangSmith required.

| Fixture / fault | Required observation |
|---|---|
| One valid PDF, several partitions, shuffled completion and repeated Send | Same plan digest and token count, exactly one reconciliation per wave, one publication. |
| Empty inventory, 200 sources, incomplete wave, conflicting duplicate, over-cap request | Explicit empty/block, bounded waves, no omission or accidental double count. |
| Missing page, OCR fallback, overlap-only quote, recovered text, gaps or mixed JSONL generations | No invented page or quote, blocked when required proof is missing. |
| Exact budget, one token over, impossible minimum, unknown encoding | Stable boundary, one bounded repack, deterministic failure. |
| Crash after partition write, during barrier, after external publish before checkpoint | Reopen SQLite, reauthorize, replay pending work without duplicate totals or external delivery. |
| Changed consent, revoked assignment, actor substitution, cross-thread resume, deletion during read or before delivery | Deny before protected access or suppress delivery. Opaque handles confer no permission. |
| Replacement, folder move, artifact change, request or policy revision change | Stale terminal outcome, new binding required. |
| Queue duplicate, concurrent resumes, timeout, cancellation, wait expiry | Single fenced writer, bounded retry, no late publish or endless resume. |
| Canary data in bodies, secrets and thrown errors | Inspect serialized state, pending writes, interrupts, Send payloads, errors and traces for zero disclosure. |
| Existing workflows and artifact isolation | Existing offline report and Ask tests remain green, unrelated packages import without LangGraph, no index or model invoked by planning. |

Cross-worker crash recovery, live authorization and atomic delivery remain deployment gates. A successful local SQLite restart would establish only local recovery.
