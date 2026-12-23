# Context-only shadow integration · Phase 09

**Packaged locally and exercised end to end. Live execution is blocked.** This opt-in test uses a persistent Node subprocess and the real compiled Python graph. It creates no web route, production queue, IAM permission or model request. Folder report and Ask triggers have no connection to the adapter.

## Run the gate

From the repository root run `npm run test:context-shadow`. On Windows PowerShell with script execution disabled, use `npm.cmd run test:context-shadow`. A failure in the Node tests, cross-runtime assertions, build or isolated imports exits nonzero.

Use Node 22.13+ with SQLite and type stripping, npm and Python 3.12. A fresh checkout without installed dependencies needs a prepopulated npm cache for package-lock.json, uv on PATH and a populated offline uv cache including Python 3.12 and requirements-dev.txt. The runner uses offline npm ci only when node_modules is absent. It prefers the isolated document-pipeline/build/context-env interpreter, then an active virtual environment, then offline uv. Supply dependency caches in advance on disconnected systems. The verified Windows run used installed Node modules and the isolated interpreter. The offline uv dependency bootstrap was also checked separately.

## What crosses the boundary

1. The local producer fixture supplies two synthetic PDF keys and C04 associations in the real portal case model. Worker test doubles stand in for S3, Docling conversion, chunking and indexing. `worker.process` runs the real `chunk_records` and JSONL serialization. Only the resulting chunks.jsonl representation is pinned for this scenario. The local lineage catalog supplies the original and output versions, digests, owner join and one-page count. No upload worker or Ask code runs in the context package.
2. `dispatchContextShadow` does nothing unless provided an explicitly enabled server-side local transport. `buildInventoryJob` uses the actual TypeScript identity, attorney/owner, case revision, consent, folder, association and catalog checks against an in-memory SQLite D1 double. The transport sends the job's exact Uint8Array, base64 encoded for line framing. Python decodes it directly into `InventoryMessage`. Header and page bytes stay behind the live Node resolver. Catalog setup and receipt joins are private fixture operations, separate from the queue message.
3. `run_shadow` requires explicit local mode, a scoped LocalLedger and the async SQLite saver. It reauthorizes the job before checking the correlation-bound cancellation port. `run_context_graph` invokes the existing StateGraph, using the authorized run binding and claims. The input projection supplies no invented facts or legal releases. The test counter measures UTF-8 bytes. Native production tokenizer assets were not exercised.
4. The authorized `ContextManager.iter_packages` performs delivery with exact recounting. The shadow verifier checks source references, versions, canonical ordinals, quote digests and the pinned unit's locations. The one-page receipt restricts located passages to page 1. Diagnostics contain aggregate precision and counts, allowlisted graph steps, status, graph version and scoped handles. The trace is limited to 64 node names from at most 32 recent checkpoints. No passage, page text, grant, object key or raw checkpoint is returned. No processing acknowledgment is sent.

The valid trace was `validate_scope → bind_snapshot → inventory → dispatch → inspect_partition × 2 → reconcile_wave → resolve_profile → collect_candidates → select → pack → verify_plan → verify_coverage → publish_plan`. Two concurrent events yielded COMPLETE_PLAN and IN_PROGRESS. Redelivery returned the same reference, and the next request revision produced a distinct plan. The ledger held exactly two publications for two revisions. The initial plan delivered one package with two located passages and zero processed documents.

| Event | Observed behavior |
|---|---|
| Storage version changes after planning | STALE on the original event and replay. No hydration or delivery. |
| Caller loses access | DENIED, no publication or scoped payload. |
| Correlation cancelled after planning | CANCELLED. Historical publication retained, zero deliveries. |
| Permanent derived read failure | PARTIAL_PLAN with FAILED, NO_UNITS and UNAVAILABLE. No delivery. |

## Retry and cancellation ownership

- The simulated queue supplies opaque bytes only. Duplicate events retain the authorized binding. An active claim returns IN_PROGRESS. A changed immutable input requires an authorized new revision. Retire old resolver bindings on supersession.
- The workflow host owns current access, correlation, cancellation and replay. Only a validated interrupt decision uses `Resume`. Process recovery uses the original queue event and no decision. See [recovery rules](coverage.md). The local cancellation double is checked before execution, after planning and before each package. It cannot recall material already delivered.
- The graph owns bounded survey waves and repacks. The artifact adapter retries a transient timeout or connection failure once per protected read. Waiting on an already pinned temporary prerequisite allows at most two graph-level retries. Do not add automatic queue retries to terminal stale, denial, cancellation, permanent artifact failure or invalid input. The gate does not emulate a provider or queue redrive service.

## Package and live prerequisites

`document-pipeline/scripts/build_context_zip.py` copies the context modules, evidence_paths and installed runtime wheel dependency closure into the ignored `document-pipeline/build/context-shadow.zip`. It extracts into an isolated directory and starts Python with `-I -S` to import the consumer and instantiate a file-backed async saver. Native binaries match the build host. The shared conversion build context excludes the package and phase tests through `document-pipeline/.dockerignore`. Ask and indexer ZIP scripts use explicit module lists. Their manifests were checked statically. No shared Docker image or unrelated Lambda ZIP was rebuilt or deployed.

A live host needs a private authenticated transport for InventoryMessage bytes plus a server-owned binding resolver for current scoped header and page reads, versioned artifact receipts, authorized projection and payload ports, and cancellation tied to that exact correlation and revision. It needs distributed run claims, an approved shared checkpointer and ledger with retention, production token/framing settings and a target-platform build and deployment smoke test. The existing folder requestId and report cancellation state have no verified criterion-run mapping. This test does not reuse them or infer authority from them. No local persistence fallback is configured for production.
