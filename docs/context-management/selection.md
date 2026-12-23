# Context selection · Phase 05

The caller pins one criterion, one stage, one request revision and the SHA-256 of `Config.model_dump_json()` in the authorized v2 header. `fingerprint(Config())` supplies the default configuration digest. The queue still carries only its schema version and run reference. Legacy `context` runs retain [survey behavior](artifact-survey.md).

Following reconciliation the same compiled ContextGraph runs `resolve_profile → collect_candidates → select`. Inject `SelectionServices` via `run_context_graph`. Clients stay in invocation context. A fresh read checks the header, live binding, config and applicable policy at every selection node. The store must reauthorize on each read and write, reject collisions and restrict access by scope and snapshot. The graph returns status only. The test harness resolves the checkpoint's selection reference through the authorized store and compares its digest. A stored intermediate value alone grants no delivery rights.

## Inputs and priorities

`Inputs.read` is a trusted server projection for the pinned request. It receives an allowlist of compact fields and topics plus the stage rule. Return only current records relevant to that assignment, including every material adverse record, competing version, required locator and exception even when outside the normal stage filter. Keep values, claim text and quotes in their authoritative stores. Supply immutable record references, versions and exact content digests. Validate provenance before constructing records. Only reviewed facts and claims registry entries may use their respective trust labels. Never derive trust or association from a filename, passage, classifier, training label, report or search result.

| Criterion | Supplied topics prioritized |
|---|---|
| C01 awards | Recipient, issuer, selection, recognition |
| C02 membership | Type, admission, basis |
| C03 published material | Applicant reference, publication, independent coverage |
| C04 judging | Invitation and completion separately |
| C05 contributions | Attribution, adoption, independent impact, contrary evidence |
| C06 authorship | Identifier, byline, publication, alias, duplicate edition |
| C07 display | Work, exhibition, venue, date, visual reference |
| C08 role | Responsibility, outcome, organization |
| C09 remuneration | Currency, period, location, compensation, comparator |
| C10 performing arts | Receipt, date, attribution, work |

| Stage | Mandatory when present | Approved policy required |
|---|---|---|
| evidence_review | Original passages first | No |
| assessment | Reviewed facts | Yes |
| conflict_resolution | Conflicts and all competing records | No |
| claim_generation | Reviewed facts and limitations | Yes |
| drafting | Approved claims and exhibit links | No |
| validation | Independent original units and approved claims | Yes |
| repair | Errors and affected records | Yes |
| incremental_regeneration | Feedback and changed dependencies | No |

This policy matrix is an implementation default. The separate read-only `ApprovedPolicy` port must resolve the pinned handle and version for the exact criterion and stage. Missing or mismatched releases block with `MISSING_POLICY`. Fixtures simulate approval only. No policy text enters the graph.

## Selection and replay

- Keep one obligation per assigned source version and criterion. Report unassigned or other-criterion sources separately. Pending, failed and partial evidence can yield a diagnostic preview. Unavailable adverse evidence carries `ADVERSE_UNAVAILABLE`. `SELECTED` describes selection only and makes no sufficiency determination.
- Inventory descriptors pin the full external manifest and survey digest. Explicit targets narrow passage descriptors to canonical ordinals. With no targets use all canonical units for source-consuming stages. Validation checks every unit independently. Drafting skips additional original reads except required or adverse targets. Parent and page expansion require an explicit target. The current artifact reader decodes a whole pinned conversion on each document read.
- Resolve quotes by source, version and canonical ordinal within the manifest. Verify SHA-256 of exact UTF-8 text without trimming. Equal original byte hashes create links while preserving distinct references. Different record versions remain distinct. Contradictory descriptions of one immutable ID block selection.
- Partition before scoring. Controls, policy, material adverse items and explicit requirements survive even at zero relevance. Profile-matched supporting items are conditional. Rank other eligible items by normalized relevance, independence and recency with default integer weights 50/30/20 totaling 100. Missing signals contribute zero without redistributing weight. Round to nine decimal places and break ties by ascending item reference. Keep twelve optional items by default. This cap does not estimate tokens.
- Each external `Preview.decisions` entry carries the stable ID, version, source pins where applicable, signals, priority, score when ranked, outcome and typed reason. `Preview.coverage` tracks source obligations and gaps. This preview precedes any packaging or downstream use.
