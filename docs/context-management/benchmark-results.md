# Offline ContextGraph benchmark

**Synthetic UTF-8 byte counts only.** These measurements describe a local planner. They do not predict model tokens, invoice amounts, production latency or legal sufficiency. [Machine-readable results](benchmark.json) contain the medians for every window and strategy, plus graph and storage measurements.

## Reproduction

Run from the repository root using the [offline environment](integration-guide.md). The verified machine used Windows AMD64, Python 3.12.16, LangGraph 1.3.5, langgraph-checkpoint 4.4.1, langgraph-checkpoint-sqlite 3.2.0 and local SQLite. Seed 20261222. Three cold/warm pairs per cell and three graph samples per scenario and size. Timing is wall time with tracemalloc enabled on a shared host. Other verification ran concurrently. Each median is independent. Corpus generation, interpreter startup, imports, metrics queries and the serial parity assertion are outside the timed region.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe tests/context_benchmark.py --output ../docs/context-management/benchmark.json --repetitions 3
```

The command replaces the specified output. Use a separate destination to compare reruns. No price was supplied. Optional `--price` takes an explicit nonnegative input price per million synthetic units. The optional estimate multiplies aggregate input by that price divided by one million. It does not include output or assume a provider discount.

## Fixture and scoring

- `document-pipeline/tests/context_benchmark.py` constructs 60 and 200 authorized document records through `worker.chunk_records` and chunks.jsonl. Two located units per document represent an evidence passage and an optional annex. Each corpus also has an out-of-scope pin owned by someone else. Four duplicate originals (22–25) copy 1–4. Their distinct source IDs remain obligations. The originals include contrary years (2023 and 2024), independent supporting sources and an instruction embedded as untrusted evidence. Source 5 has an indivisible oversized passage.
- The first 25 or 83 documents are assigned to C06. The rest plus the eight multi-criterion records are assigned to C01. The generator fixes required (source, ordinal zero) pairs before selection. Their counts are 25 and 43 for 60, then 83 and 125 for 200. Incomplete fixtures declare a missing third page on source 2 and omit the last assignment. The edit changes only original 3, leaving its previous copy unchanged and advancing the version and snapshot.
- Within each comparison all strategies have the same authorized inventory, criterion, assessment stage, synthetic pinned release, reviewed year pair, instructions and required IDs. Scoring compares hydrated passage identities to the generator's independent sets. `resolved` counts distinct authorized source/ordinal pairs. `contrary` counts the two opposing original IDs. Feasible runs also assert that the workload retains both reviewed years and that each batch includes the approved release. The reader checks content digests during hydration. Separate exhaustive tests compare every assigned quote and version directly to the serialized fixture.
- The serial oracle uses one read at a time. It surveys every artifact, enumerates the baseline, resolves policy and projection, collects and selects, measures, packs, then hydrates for verification and delivery. **All** expands to every authorized unit for each assignment. **Criterion** expands to both units of each assigned document. Both pay the additional reads for this expansion. **Hierarchy** uses only the assigned targets. All three count full JSON lines including default and null metadata. **Compact** uses the actual compact JSON-lines representation, omitting default and null metadata, plus a scoped measurement cache. No source text is shortened. Only Compact reuses measurements on the warm pass. The reference exists only in tests.
- A batch reserves 400 instruction, 200 task, 100 tool, 100 framing, 1,000 output and 200 safety units. Aggregate input includes 800 per batch and all serialized content, including each copy of control, inventory and policy. `overhead` includes all 2,000 reserved units per batch. `shared` counts every shared copy and `repeated` counts copies beyond the first. Reads are actual body read attempts including retries, fallback reads if any, verification and delivery. Only chunks.jsonl is pinned here. No alternative representation was available for fallback. Reads exclude portal and receipt metadata calls. Peak KiB measures traced Python allocations during cold work, excluding the prebuilt fixture and native allocations.

## Batch feasibility and input volume

Each cell gives **batch count / total input** across the entire assignment. Only a count of one fits a single request. B means ITEM_TOO_LARGE even with batching. Its zero input in the raw results represents no delivery. The large C06 source also blocks All when planning C01 at 8k because All includes that source.

| Docs | Criterion | Window | All | Criterion only | Hierarchy | Compact |
| --- | --- | --- | --- | --- | --- | --- |
| 60 | C06 | 8k | B | B | B | B |
| 60 | C06 | 16k | 7 / 95320 | 3 / 44123 | 2 / 24023 | 2 / 22783 |
| 60 | C06 | 32k | 3 / 89120 | 2 / 42573 | 1 / 22473 | 1 / 21410 |
| 60 | C06 | 64k | 2 / 87570 | 1 / 41023 | 1 / 22473 | 1 / 21410 |
| 60 | C06 | 128k | 1 / 86020 | 1 / 41023 | 1 / 22473 | 1 / 21410 |
| 60 | C01 | 8k | B | 11 / 73300 | 5 / 32094 | 5 / 29855 |
| 60 | C01 | 16k | 7 / 95315 | 5 / 64000 | 2 / 27444 | 2 / 25736 |
| 60 | C01 | 32k | 3 / 89115 | 2 / 59350 | 1 / 25894 | 1 / 24363 |
| 60 | C01 | 64k | 2 / 87565 | 1 / 57800 | 1 / 25894 | 1 / 24363 |
| 60 | C01 | 128k | 1 / 86015 | 1 / 57800 | 1 / 25894 | 1 / 24363 |
| 200 | C06 | 8k | B | B | B | B |
| 200 | C06 | 16k | 21 / 297770 | 9 / 128018 | 4 / 58677 | 4 / 55575 |
| 200 | C06 | 32k | 10 / 280709 | 4 / 120263 | 2 / 55575 | 2 / 52827 |
| 200 | C06 | 64k | 5 / 272954 | 2 / 117161 | 1 / 54024 | 1 / 51453 |
| 200 | C06 | 128k | 3 / 269852 | 1 / 115610 | 1 / 54024 | 1 / 51453 |
| 200 | C01 | 8k | B | 32 / 212025 | 14 / 91357 | 13 / 84019 |
| 200 | C01 | 16k | 21 / 297765 | 13 / 182556 | 6 / 78949 | 5 / 73027 |
| 200 | C01 | 32k | 10 / 280704 | 6 / 171699 | 3 / 74296 | 3 / 70279 |
| 200 | C01 | 64k | 5 / 272949 | 3 / 167046 | 2 / 72745 | 2 / 68905 |
| 200 | C01 | 128k | 3 / 269847 | 2 / 165495 | 1 / 71194 | 1 / 67531 |

Of 80 cells, 25 fit one request, 45 require multiple requests and 10 are blocked. Every feasible cell has **100% required-ID recall**, zero required omissions, zero invented IDs and both opposed year IDs. Every emitted passage resolves to the authorized fixture. All resolves 2 × document count. Criterion resolves 2 × assigned count. Hierarchy and Compact resolve the assigned count. Blocked cells omit all required IDs, resolve none and retain neither year. No partial response is credited.

Focused planning deliberately targets ordinal zero only. The compiled result is PARTIAL_PLAN wherever feasible because the independent denominator still includes the annexes. In the incomplete case PARTIAL_PLAN has **no** deliverable reference. A separate exhaustive verification without target narrowing reached COMPLETE_PLAN and resolved all 50 and 166 assigned C06 passages respectively. These are separate correctness checks, outside the strategy timing comparison.

## Local computation at 32k

Median milliseconds and artifact read attempts are cold / warm. Peak is cold KiB. Repeated is the extra shared input beyond one copy. The JSON includes these measurements for every window. Each cold/warm pair had identical schedules and identical aggregate input. Representation, selected content and repeated batch overhead account for the input differences. A cache hit changes local work and grants no inference discount.

| Docs | Criterion | Strategy | ms | Reads | Peak KiB | Repeated |
| --- | --- | --- | --- | --- | --- | --- |
| 60 | C06 | all | 1153.65 / 1241.84 | 565 / 565 | 1052.54 | 1500 |
| 60 | C06 | criterion | 651.05 / 638.71 | 320 / 320 | 554.81 | 750 |
| 60 | C06 | hierarchy | 486.41 / 521.41 | 220 / 220 | 326.32 | 0 |
| 60 | C06 | compact | 494.9 / 415.61 | 220 / 195 | 314.51 | 0 |
| 60 | C01 | all | 1476.29 / 1550.92 | 583 / 583 | 1087.1 | 1500 |
| 60 | C01 | criterion | 1121.82 / 1171.57 | 464 / 464 | 827.5 | 750 |
| 60 | C01 | hierarchy | 670.45 / 696.97 | 292 / 292 | 414.85 | 0 |
| 60 | C01 | compact | 670.82 / 587.88 | 292 / 249 | 433.26 | 0 |
| 200 | C06 | all | 4772.51 / 5161.32 | 1883 / 1883 | 3225.3 | 6759 |
| 200 | C06 | criterion | 3592.84 / 3239.25 | 1064 / 1064 | 1560.21 | 2253 |
| 200 | C06 | hierarchy | 2167.63 / 2141 | 732 / 732 | 776.78 | 751 |
| 200 | C06 | compact | 2834.93 / 3061.34 | 732 / 649 | 809.31 | 574 |
| 200 | C01 | all | 3924.27 / 3947.88 | 1925 / 1925 | 3288.31 | 6759 |
| 200 | C01 | criterion | 2738.92 / 2762.94 | 1400 / 1400 | 2189.98 | 3755 |
| 200 | C01 | hierarchy | 1707.15 / 1662.33 | 900 / 900 | 1011.81 | 1502 |
| 200 | C01 | compact | 1732.05 / 1390.59 | 900 / 775 | 1105.64 | 1148 |

## Compiled graph and recovery

The compiled graph ran once against the serial Compact schedule at each of the 20 size/criterion/window combinations. Each feasible run matched ordered batch specifications and content counts. Both C06 8k cases blocked as expected. Additional C06 32k measurements below use three independent trials per row. Each trial varies cooperative read completion order with a seeded number of event-loop yields. There is no network delay model.

Cold uses an empty cache, fresh ledger and saver. Warm reuses the three-worker cold scoped cache with a fresh ledger and saver. Edit uses that cache with the changed source. Interrupt starts with a missing pinned artifact, restores it and resumes by token. Incomplete runs separately with the declared page and assignment gaps. Setup measures manager, graph and storage context construction. Execution includes authorization, graph, durable publication and lazy package hydration where permitted. No delivery is acknowledged in these timings. Interrupt totals sum both calls and take the larger memory and parallelism peaks. Read counts include unsuccessful attempts.

Super-steps count persisted nonempty next-node sets excluding internal start. Nodes count scheduled tasks including each partition. Waves count reconcile_wave steps. These are logical steps from history. An interrupt re-enters the waiting node within its pending step. Checkpoints and writes count SQLite checkpoint rows and associated persisted write rows. Bytes sum checkpoint blobs, metadata lengths and write values. They exclude database indexes, file overhead and external manifests. Publications include diagnostic coverage records even without deliverable packages.

| Docs | Scenario | Limit | Setup ms | Run ms | Reads | Peak parallel | Peak KiB | Cost hits | Repeated |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 60 | cold | 1 | 56.51 | 1143.59 | 220 | 1 | 996.85 | 0 | 0 |
| 60 | cold | 3 | 55.61 | 998.57 | 220 | 3 | 999.58 | 0 | 0 |
| 60 | warm | 3 | 50.74 | 852.15 | 170 | 3 | 917.73 | 25 | 0 |
| 60 | edit | 3 | 51.61 | 925.28 | 196 | 3 | 893.97 | 24 | 0 |
| 60 | interrupt | 3 | 53.9 | 1319.82 | 280 | 3 | 986.93 | 0 | 0 |
| 60 | incomplete | 3 | 49.8 | 714.69 | 145 | 3 | 731.43 | 0 | — |
| 200 | cold | 1 | 50.98 | 2752.94 | 732 | 1 | 2909.83 | 0 | 574 |
| 200 | cold | 3 | 50.58 | 2791.54 | 732 | 3 | 2914.38 | 0 | 574 |
| 200 | warm | 3 | 50.8 | 2383.86 | 566 | 3 | 2671.93 | 83 | 574 |
| 200 | edit | 3 | 53.2 | 2566.76 | 650 | 3 | 2881.19 | 82 | 574 |
| 200 | interrupt | 3 | 54.3 | 3762.34 | 932 | 3 | 2882.26 | 0 | 574 |
| 200 | incomplete | 3 | 55.21 | 1874.02 | 483 | 3 | 2179.48 | 0 | — |

| Docs | Scenario | Limit | Steps | Nodes | Waves | Checkpoints | Writes | Bytes | Publications |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 60 | cold | 1 | 22 | 33 | 4 | 24 | 135 | 140879 | 1 |
| 60 | cold | 3 | 22 | 33 | 4 | 24 | 135 | 141123 | 1 |
| 60 | warm | 3 | 22 | 33 | 4 | 24 | 135 | 140980 | 1 |
| 60 | edit | 3 | 22 | 33 | 4 | 24 | 135 | 140961 | 1 |
| 60 | interrupt | 3 | 36 | 58 | 8 | 38 | 231 | 282307 | 1 |
| 60 | incomplete | 3 | 20 | 31 | 4 | 22 | 126 | 122812 | 1 |
| 200 | cold | 1 | 49 | 86 | 13 | 51 | 303 | 501594 | 1 |
| 200 | cold | 3 | 49 | 86 | 13 | 51 | 303 | 501303 | 1 |
| 200 | warm | 3 | 49 | 86 | 13 | 51 | 303 | 501918 | 1 |
| 200 | edit | 3 | 49 | 86 | 13 | 51 | 303 | 501552 | 1 |
| 200 | interrupt | 3 | 90 | 164 | 26 | 92 | 567 | 1034964 | 1 |
| 200 | incomplete | 3 | 47 | 84 | 13 | 49 | 294 | 470001 | 1 |

### End-to-end difference from the serial reference

The gap includes durable writes, reauthorization, coverage reconciliation, different read scheduling and graph orchestration. It cannot isolate scheduler cost. The compiled graph with concurrency one gives a second control. Completed replay uses the original thread and still checks live sources and hydrates packages. It adds zero checkpoint writes or publications.

| Docs | Limit | Serial ms | Graph ms | Gap ms | Replay ms | Replay reads |
| --- | --- | --- | --- | --- | --- | --- |
| 60 | 1 | 494.9 | 1143.59 | 648.69 | 302.99 | 85 |
| 60 | 3 | 494.9 | 998.57 | 503.67 | 282.48 | 85 |
| 200 | 1 | 2834.93 | 2752.94 | -81.99 | 920.51 | 283 |
| 200 | 3 | 2834.93 | 2791.54 | -43.39 | 819.72 | 283 |

- **60 documents.** Resuming took 1003.64 ms within 1319.82 ms total and surveyed 60 sources again. The single-source edit changed passage cost hits from 25 to 24, reads from 170 to 196 and aggregate input from 21410 to 21420. The unedited digest starts with `60877497820e76d7` and the revised one starts with `1bab3827b9fb192f`.
- **200 documents.** Resuming took 2622.11 ms within 3762.34 ms total and surveyed 200 sources again. The single-source edit changed passage cost hits from 83 to 82, reads from 566 to 650 and aggregate input from 52827 to 52837. The unedited digest starts with `54ba48b6131a2a77` and the revised one starts with `89800f18efadc16c`.

All unchanged deliverable runs agreed on logical digest within each size, including the resumed runs. Raising the cold worker limit from one to three reduced the median at 60 documents and increased it at 200. At 200 the graph and serial samples were taken during different periods of host load. The negative gaps and the slower warm serial C06 sample despite fewer reads warrant a controlled rerun before sizing infrastructure. The concurrency comparison uses a local cooperative adapter and three samples per row. It does not establish a production speedup. No scenario establishes provider cost or real-world coverage.
