# Cache boundaries and replay safety · Phase 08

## Trust and invalidation

The portal owns the current actor, case, assignments, consent, deletion state and revision. The v2 boundary checks `authorize`, `resolve_run` and the digest of `read_authorized`. The TypeScript job's `readAuthorized` scans the live evidence catalog and compares the pinned inventory. Every adapter must preserve that check, including tombstones and folder membership. A frozen header alone is insufficient. A missing, expired or unavailable authorization channel stops protected work. No grant is cached.

| Change | Pull-time dependency and behavior |
|---|---|
| Actor, attorney assignment, ownership, consent | Live scope and binding. Deny revoked access and isolate different users and cases. |
| Replace, delete, move or reassign a source | Revalidate the inventory, source version and conversion receipt. Stop old reads. New associations affect the full manifest even when the previous selection was empty. |
| Edit intake, facts, reviewer state or external candidates | Require the current case revision, projection fingerprint, record versions, field digests and supplied association metadata. Supply explicit profile_version, reviewer_version and external_digest pins when changes cannot be observed in the projected values. |
| Policy, task, model or limits | Recheck the exact approved release, configuration, header, request revision and disjoint limits. An overhead change uses the portal revision port. Issue a fresh authorized revision on immutable dependency drift. |
| Unrelated award added | Rebuild the authorship selection against the new snapshot. An unchanged scoped passage can reuse its measured token cost. |

The plan carries a dependency digest. Publication, completed replay, expansion and batch delivery validate current dependencies. A plan from before this required digest needs rebuilding. No content is read from historical checkpoint state. A caller already holding material received before revocation is outside the reader's control. Revocation stops subsequent protected reads and yields, including a suspended iterator. Discard in-flight output on denial or drift.

## Reuse and limits

`SelectionServices.cache` owns a process-local `ScopedCache`. Share it explicitly across equivalent server invocations to reuse per-source costs. The default is 256 entries and 4 MiB of serialized values with a 300-second absolute monotonic TTL. A lock protects LRU mutations. Reads do not refresh expiry. Expire lazily on access and evict least recently used entries under either limit. Oversized results bypass storage. `purge(scope)` clears a scope on demand. Key material is hashed. No application cache holds text, credentials, clients, access decisions, raw profile data or complete packages.

- Batch descriptors and previews use the immutable snapshot header, authorization scope, case, revision, inventory, stage, criterion, projected inputs, approved policy digest, configuration, survey results, budget and algorithm version. The projection port is always consulted. The preview key also incorporates the exact batch digest. Only successful immutable computation results are reusable.
- Source measurements store a token count and rendered field digest. The key covers scope, case, source/version, conversion receipt, canonical ordinal, exact text digest, JSON-lines representation, model, version and tokenizer identity. A custom tokenizer must expose a stable `cache_version` for reuse. Changing its implementation requires a new version. A hit still resolves the live receipt. Independent verification and delivery always rehydrate and recount.
- LangGraph node caching is disabled. In the synthetic one-document planning test, cold and warm builds read the protected artifact body four and two times respectively. The warm build still surveys and verifies. After adding a certificate, the fresh authorship build read the existing source three times and the other source once. These are body reads, not portal authorization counts. No live performance claim is implied.

## Recovery and retention

`build_context_graph` returns a server-side ContextGraph handle. The underlying compiled graph and saver are private infrastructure. Do not expose them to clients. `run_context_graph` uses the existing opaque message and derives its thread from the current binding. `inspect_context` accepts only that v2 message and returns current status and allowlisted counters after checking access before and after inspection. There is no client history, state mutation, checkpoint selector or time travel API. Tests inspect private saver data only for forensic assertions.

Use the [durable setup](coverage.md) for offline runs. A resume decision must match the active interrupt. A transactional claim on the hashed nonce prevents two independent local runners from both applying it. A crashed claimant can retry an unchanged waiting interrupt after 120 seconds. Ordinary pending task recovery still uses no decision. A completed publication remains idempotent.

The local ledger registers a fixed lifetime at first use, at most 24 hours, including waiting runs. Reads do not extend it. Expired runs fail closed. Stop workers and call `await ledger.purge_expired(saver)` on the same private local pair at least daily and before discarding a fixture. This deletes the associated objects, publications, deliveries, resume claims and LangGraph threads. Opaque run hashes and expiration times remain as tombstones until the entire isolated fixture is discarded. Destroy both files and SQLite sidecars together when retiring the offline fixture. No background cleanup service is installed. Local SQLite deletion does not guarantee physical erasure. Production requires approved shared storage, retention enforcement and distributed claims.
