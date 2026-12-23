# Context Management handoff · 10 of 10 · 2026-12-22

**PASS for both offline gates. Deployed readiness BLOCKED.** Phase 1 Context Management ends here. The [architecture](architecture.md), [integration guide](integration-guide.md) and [benchmark](benchmark-results.md) describe the compiled graph, operating procedure and reproducible limits.

## Phase checklist

| Phase | Local gate | Evidence in this checkout |
|---|---|---|
| 01 Audit | PASS | [Ingestion trace](ingestion-contract.md) and [graph design](graph-design.md). The Python 3.12 gap recorded below is closed locally with the isolated suite. The historical live Firebase result remains unverified. |
| 02 Contract | PASS | [v1 contract](contract-v1.md) and test_context.py cover scoped binding and the compiled graph boundary. |
| 03 Inventory | PASS | [v2](inventory-v2.md), portal tests and test_inventory.py cover authorization, manifest pages, revisions and claims. |
| 04 Artifacts | PASS | [Artifact survey](artifact-survey.md), test_artifacts.py and test_survey.py cover producer format, lineage, missing sources and wave reconciliation. |
| 05 Selection | PASS | [Decision matrix](selection.md) and test_selection.py verify projections, pinned releases and trust exclusions. |
| 06 Packing | PASS | [Packing](packing.md) and test_packing.py cover conservation, exact recounts, NO_PROGRESS, repack and stale delivery. |
| 07 Coverage | PASS | [Coverage](coverage.md) and test_coverage.py verify independent denominators, restart, publication and attempt accounting. |
| 08 Caching | PASS | [Caching](caching.md) and test_caching.py cover changed pins, live guards, private channels, resume races and expiry. |
| 09 Integration | PASS | [Shadow gate](integration.md) re-exercised actual queue bytes, producer serialization, compiled graph, lazy delivery and isolated local ZIP. |
| 10 Verification | PASS | Six verification cases, 80 benchmark cells, 20 compiled parity checks and 36 detailed graph samples. 25 single-request, 45 multi-batch and ten blocked strategy cases. Every feasible case retained both year IDs and all required evidence. Full offline suites below. |

## Decisions and paths

- `document-pipeline/src/context_management/packing.py` adds `ContextPlan.logical_digest()` for schedule comparisons. Immutable inputs and ordered decisions remain bound. Plan handle, intermediate capacity and attempt count are excluded. Timing and checkpoint thread never enter the logical plan. The full fingerprint remains authoritative for delivery.
- `document-pipeline/tests/context_benchmark.py` adds a test-only deterministic oracle and the compiled workload driver. `document-pipeline/tests/test_verification.py` checks randomized completion, duplicate and conflicting partitions, worker retry, lost acknowledgment, privacy markers, late denial, incomplete and foreign sources, and exhaustive quote and version resolution. `document-pipeline/.dockerignore` excludes these two files from the conversion build.
- `.github/workflows/document-pipeline-aws.yml` adds Node 22 and lockfile installation at the repository root to the Python test job for the cross-runtime fixture. CI still selects Python 3.12 and installs requirements-dev.txt. No deployment step changed. The hosted Ubuntu workflow was not run.
- `docs/context-management/` adds architecture.md, integration-guide.md, benchmark-results.md and benchmark.json, and updates this handoff. The measured focused assignment deliberately leaves optional annexes outstanding. A successful recall check does not authorize marking coverage complete. Exhaustive tests independently reached COMPLETE_PLAN for both sizes. No production tokenizer or live data was used.

## Commands and outcomes

Run each line from a fresh PowerShell at the checkout root unless shown as a multiline command. The Windows interpreter and disposable Node installation are under ignored build paths. Existing portal dependencies were available. The default Python 3.14.7 still lacks boto3. Isolated 3.12.16 has boto3 1.45.5, pytest 9.2.0 and LangGraph 1.3.5. The first Node binary installation encountered sandbox EACCES. The approved retry installed 22.24.0 outside tracked dependencies.

```powershell
python -c "import sys,importlib.util as u; print(sys.version,u.find_spec('boto3') is not None)"
npm.cmd install --prefix document-pipeline/build/verify-node --ignore-scripts --no-save --no-package-lock --no-audit --no-fund --fetch-retries=0 node-win-x64@22
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -c "from importlib.metadata import version; import platform; print(platform.python_version(),platform.machine(),version('boto3'),version('langgraph'),version('pytest'))"
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; node -v; node scripts/migrate-d1.mjs --check
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; $files = Get-ChildItem tests -Filter '*.test.ts' -File | Where-Object Name -ne 'e2e-live-firebase.test.ts' | Select-Object -ExpandProperty FullName; $files.Count; node --experimental-strip-types --test @files 2>&1 | Tee-Object -FilePath document-pipeline/build/offline-tests.log | Select-Object -Last 15; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js . --ignore-pattern dist --ignore-pattern 'document-pipeline/build/**'; $LASTEXITCODE
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; node node_modules/eslint/bin/eslint.js . --ignore-pattern dist --ignore-pattern .next --ignore-pattern 'document-pipeline/build/**' 2>&1 | Tee-Object -FilePath document-pipeline/build/verify-lint.log | Select-Object -Last 6; $LASTEXITCODE
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; $env:WRANGLER_SEND_METRICS='false'; $env:NEXT_TELEMETRY_DISABLED='1'; node scripts/run-framework.mjs build 2>&1 | Tee-Object -FilePath document-pipeline/build/verify-build.log | Select-Object -Last 14; $LASTEXITCODE
```

Migration check passed for 16 files and 34 tables. All 494 Node tests in 52 offline files passed with zero skips. The explicit list omits only `tests/e2e-live-firebase.test.ts`. No attempt to reproduce or dismiss its historical live failure. TypeScript and framework build exited zero. The build reported unclassified routes. Both lint runs reported 1,721 warnings and zero errors. Ignored local build dependencies were excluded. No warning was attributed to the new context paths.

```powershell
npm.cmd run test:context-shadow
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; node scripts/check-context-shadow.mjs
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -c "import sys;sys.path.insert(0,'src');from context_management.graph import build_context_graph;from langgraph.checkpoint.memory import InMemorySaver; print(build_context_graph(InMemorySaver())._compiled.get_graph().draw_mermaid())"
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_verification.py -q --tb=short
$env:Path="$PWD\document-pipeline\build\verify-node\node_modules\node-win-x64\bin;$env:Path"; Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe tests/context_benchmark.py --output ../docs/context-management/benchmark.json --repetitions 3
```

The documented shadow command passed with default Node 25. Repeating its entry point under Node 22 passed two Node tests, five Python scenarios and the extracted ZIP smoke including the async saver. Graph topology was checked against compiled Mermaid output. Initial pytest passed 348 cases, then 350 passed in 140.71 seconds after adding both exhaustive cases. The focused test command passed all six. The temporary T drive maps an isolated build directory to accommodate older root-relative /tmp tests on Windows. Use an unused drive letter. The benchmark completed with three repetitions and the default synthetic counter. See [per-cell medians](benchmark.json).

<details>
<summary>Consumer example smoke command</summary>

The first inline Windows command lost quotes before execution. Piping the same test through stdin compiled the starter snippet and exercised the guide's delivery function. The synthetic consumer increased tool overhead, observed zero consumption on the first pass, advanced revision 1 to 2 and acknowledged two batches after rechecking.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; @'
import sys, re
sys.path.insert(0,"tests")
from context_benchmark import *
from context_management.manager import ContextManager
guide = Path("../docs/context-management/integration-guide.md").read_text(encoding="utf8")
first, second = re.findall(r"```python\n(.*?)```",guide,re.S)
compile(first,"start","exec")
exec(second)
class Fake:
    calls = 0
    def measure(self, package):
        overhead = RESERVE.model_copy(update={"tools":110})
        return MeasuredInput(len(package.serialize().encode())+810, overhead)
    async def consume_once(self, package, checked):
        self.calls += 1
        return "success"
async def smoke():
    f=corpus(60)
    f.hints=[h.model_copy(update={"targets":()}) for h in f.hints]
    with TemporaryDirectory() as tmp:
        async with opened(Path(tmp),f) as cm:
            p=services(f,cm.coverage,32000)
            cm.planning=replace(p,limits=p.limits.model_copy(update={"mode":"exhaustive"}))
            fake=Fake()
            first=await cm.build_context(f.portal.message)
            revised=await deliver(cm,f.portal.message,fake)
            assert fake.calls==0 and revised.revision>first.revision
            final=await deliver(cm,f.portal.message,fake)
            assert fake.calls==len(final.packages) and (await cm.coverage_report(f.portal.message)).consumed
            print("PASS",first.revision,final.revision,fake.calls)
asyncio.run(smoke())
'@ | .\build\context-env\Scripts\python.exe -
```

</details>

## Remaining boundary

The next consumer interface is `ContextManager.build_context(message: bytes)` and `coverage_report(message)` with current authorized services, followed by `iter_packages(plan.plan_ref)`. Measure final serialized size and return typed `Overhead` via `repack` before committing. Record a real result with `acknowledge(plan.plan_ref, package.delivery, result)`. A future host must provide the authoritative revision adapter and a consumer with durable deduplication. No Prompt Assembler, parent executor or agent dispatch was implemented.

Live operation still requires authenticated transport, current portal binding and receipt services, approved releases and tokenizer/framing settings, distributed claims, shared checkpoint and ledger retention, cancellation mapping and a target-platform build. The Windows local package smoke does not cover the shared Docker image's real-model self-test or deployed Lambda ZIPs. No Docker build, live Firebase, cloud call, inference, tracing service or deployment ran.

Preflight and final checks used `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff`, `git diff --check`, `git diff --cached --shortstat` and `git diff --cached --check`. Branch loginfeature, HEAD a0836d5bda5c3d8d28c7da955a06d53787d9601e and MERGE_HEAD 10f69c6ad38d2a97f287d715619e10dd90dbb020 remained unchanged. No unmerged paths. Staged totals stayed at 78 files, 7,927 additions and 96 deletions. Unstaged whitespace passed. The existing staged blank line at document-pipeline/src/parallel_convert.py:140 still fails the cached check. Preserved the prior package.json and requirements-dev.txt edits. No staging or merge action.

---

# Context Management handoff · 09 of 10 · 2026-12-22

**PASS · Both offline gates. Live path BLOCKED.** Stopped at the opt-in integration boundary. [Run command, trace, retry ownership and production prerequisites](integration.md).

| Readiness | Evidence |
|---|---|
| Local end to end | Real TypeScript buildInventoryJob bytes passed over a test pipe into the Python compiled graph. Worker.process produced the consumed JSONL. Two C04 inspection workers joined at reconcile_wave. COMPLETE_PLAN yielded two page-located passages in one package, zero processed. Concurrent duplicate returned IN_PROGRESS. Redelivery reused the same plan. Two request revisions produced exactly two publications. |
| Failure paths | Replacement between planning and delivery and repeat event returned STALE. Denial, scoped cancellation and a failed read returned DENIED, CANCELLED and PARTIAL_PLAN respectively. No delivery on those paths. No processing acknowledgments. |
| Packaged | Dedicated local Windows ZIP extracted and imported under isolated Python with site packages disabled. Started the real file-backed AsyncSqliteSaver and compiled the graph. Shared Docker exclusion and Ask/indexer ZIP inclusion lists checked statically. |
| Deployed | Blocked. No approved live transport, authenticated execution and cancellation mapping, conversion receipt service, shared durable backend or distributed claims. No target-platform build, Docker self-test, cloud deployment or live integration attempted. |

## Changed paths and decisions

- `lib/context-management/shadow.ts` adds dispatchContextShadow and ShadowJob. `tests/context-shadow.test.ts` checks disabled and denied dispatch. `tests/fixtures/shadow-portal.ts` keeps the existing scoped TypeScript service online locally throughout protected reads.
- `document-pipeline/src/context_management/shadow.py` adds run_shadow, Controls and Diagnostics. `manager.py` shares ContextManager._accept with the public plan builder after graph execution. `document-pipeline/tests/test_shadow.py` exercises real worker serialization, scoped artifact reads, hydration, duplicate, revision and fault paths. Synthetic doubles cover identity backing data, object storage, conversion, chunking, indexing, receipt catalog, candidate projection, token counting and cancellation. No model call or applicant data.
- `package.json` and `scripts/check-context-shadow.mjs` add the offline command. `document-pipeline/scripts/build_context_zip.py` builds and smoke tests the dedicated runtime. `document-pipeline/.dockerignore` excludes context-only modules and tests from the shared image. `docs/context-management/integration.md` and this handoff record outcomes.

## Verification from repository root

Initial `git status --short --untracked-files=all` grouped by status, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff`, `git diff --cached --shortstat` and `git diff --cached --check` confirmed the loginfeature merge below. Rechecked unchanged HEAD and MERGE_HEAD, no unmerged paths, 78 staged files, 7,927 insertions and 96 deletions. The prior unstaged requirements-dev.txt include remains. Existing staged blank line at parallel_convert.py:140 unchanged. `git diff --check` clean.

Phase 08 prerequisites passed 16 tests. Individual shadow runs passed two Node tests and five Python scenarios. The initial dedicated ZIP smoke passed.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_caching.py -q --tb=short
```

```powershell
node --experimental-strip-types --test tests/context-shadow.test.ts
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_shadow.py -q -s --tb=short -x
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe scripts/build_context_zip.py
```

The one-command gate passed two Node tests, all five cross-runtime scenarios and the ZIP smoke. PowerShell blocked npm.ps1 for `npm run test:context-shadow`. The npm.cmd entry worked without changing execution policy. Tested the isolated installed environment and separately verified the offline uv bootstrap. A fully empty npm installation was not exercised.

```powershell
npm.cmd run test:context-shadow
```

```powershell
$env:UV_PYTHON_INSTALL_DIR="$PWD\document-pipeline\build\python"; $env:UV_CACHE_DIR="$PWD\document-pipeline\build\uv-cache"; .\document-pipeline\build\context-tools\bin\uv.exe run --offline --no-project --python 3.12 --with-requirements document-pipeline/requirements-dev.txt python -c "from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver; import pytest; print('offline Python bootstrap OK')"
```

Full Python regression including worker, harness job, Ask and artifact readers passed 344 tests. Selected Node evidence, authorization and integration suites passed 280 tests. TypeScript and targeted ESLint exited 0. No skips.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

```powershell
node --experimental-strip-types --test tests/context-shadow.test.ts tests/context-contract.test.ts tests/context-inventory.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js scripts/check-context-shadow.mjs lib/context-management/shadow.ts tests/fixtures/shadow-portal.ts tests/context-shadow.test.ts lib/context-management/inventory.ts tests/fixtures/context-portal.ts tests/context-inventory.test.ts lib/context-management/contract.ts tests/context-contract.test.ts; $LASTEXITCODE
```

## Next prerequisite

The next phase requires its numbered instructions and the passing offline gate with the live blockers above preserved. No subsequent phase work started.

---

# Context Management handoff · 08 of 10 · 2026-12-22

**PASS · Both offline gates. Production durability remains blocked.** Stopped after cache invalidation and replay protection. See [dependency keys, access checks, retention and purge](caching.md).

| Gate | Evidence |
|---|---|
| Cache | One synthetic authorship document required four cold body reads and two warm reads. Adding an awards document changed the snapshot and plan while reusing the authorship token count. Three reads for the original, one for the addition. Empty-result invalidation, isolated concurrent callers, identical task IDs in distinct cases, eviction, TTL, tokenizer, budget, policy, fact and reviewer drift tested. |
| Replay | Two independent callers raced the same SQLite interrupt. One completed, the other received STALE, one publication remained. Tests checked revocation after interrupt, deletion while holding a plan, forged state selectors, consent between batches, protected expansion, retention cleanup and seeded strings in state history, tasks, interrupt, logs, output and SQLite files. No LangGraph node caching. |
| Regression | Final isolated Python suite 339 passed, including 16 caching tests. Selected Node suite 278 passed. TypeScript and targeted ESLint exited 0. No skips. No provider, live backend or applicant data used. |

## Paths and public surface

Under `document-pipeline/src/context_management/`, `cache.py` adds ScopedCache, Cost, selection_key and cost_key. `candidates.py` extends Projection and SelectionServices. `artifacts.py` adds Artifacts.receipt_digest. `planning.py` reuses approved scoped measurements with independent recount. `packing.py` adds OfflineTokenizer.cache_version and ContextPlan.dependency_digest. `graph.py` wraps the compiled StateGraph in ContextGraph, exposes inspect_context and enforces current portal pins around execution, replay, application cache reads and state inspection. `manager.py` checks current dependencies before delivery and detaches adapter exceptions. `durable.py` adds LocalLedger.register and purge_expired with fixed local retention and transactional resume claims.

`document-pipeline/tests/test_caching.py` adds the phase gates. `test_context.py`, `test_inventory.py`, `test_packing.py`, `test_survey.py` and `test_coverage.py` inspect the private compiled graph only for test assertions. The legacy preflight now rejects denied and stale inputs before checkpointing. `tests/context-inventory.test.ts` exercises the actual TypeScript pull boundary. `docs/context-management/caching.md`, `packing.md` and this handoff document the changes and refreshed example.

## Commands and outcomes

Initial `git status --short --untracked-files=all` grouped by status, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff`, `git diff --cached --shortstat` and `git diff --cached --check` matched the pending loginfeature merge below. No unmerged paths, same HEAD and MERGE_HEAD, 78 staged files, 7,927 insertions and 96 deletions. Existing staged blank line at parallel_convert.py:140 unchanged. `git diff --check` clean. Prior unstaged requirements include and untracked work preserved.

Each PowerShell command starts at the repository root. Phase 07 prerequisites passed all 14 tests.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_coverage.py -q --tb=short
```

The initial cache run passed 14 of 16. Corrected the synthetic binding's scope when changing cases and reran the two failing tests successfully. An intermediate full run caught five exception-chain failures. The focused reproduction and post-fix rerun confirmed all five guards pass without an attached adapter exception.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_caching.py -q --tb=short
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_caching.py -q --tb=short -k 'cold or concurrent'
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_caching.py -q --tb=short -k live_guard -x
```

Full Python runs passed 323 prior tests, then 334 passed and five failed on the new exception-chain assertions, then 339 passed.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

Node, TypeScript and targeted ESLint passed. Reproduced the sample with its updated plan reference.

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts tests/context-inventory.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js lib/context-management/inventory.ts tests/fixtures/context-portal.ts tests/context-inventory.test.ts lib/context-management/contract.ts tests/context-contract.test.ts; $LASTEXITCODE
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -c "import asyncio,sys; sys.path.insert(0,'tests'); from test_packing import fixture; f,cm=fixture(1,120); p=asyncio.run(cm.build_context(f.portal.message)); print(p.model_dump_json(include={'schema_version','plan_ref','revision','capacity','attempts','packages','status'},indent=2))"
```

Final merge check.

```powershell
git branch --show-current; git rev-parse HEAD MERGE_HEAD; git ls-files -u; git diff --stat; git diff --cached --shortstat; git diff --cached --check; git diff --check; git status --short --untracked-files=all | Select-Object -Last 41
```

## Limits and next prerequisite

Defaults are 256 cache entries, 4 MiB serialized values, five minutes without renewal, 24 hours maximum local ledger lifetime and a two-minute local resume claim. Expired storage cleanup requires offline maintenance. Production requires a shared saver, ledger, distributed claims, trustworthy fresh projection versions and a live portal that revalidates inventory and deletions. Older plan payloads missing the dependency digest require regeneration. The next phase needs its numbered instructions and a freshly authorized published plan. No later phase started.

---

# Context Management handoff · 07 of 10 · 2026-12-22

**PASS · Both offline gates. Production persistence BLOCKED.** Stopped at coverage publication and the independent consumer acknowledgment API. [Coverage, recovery, invocation and limitations](coverage.md).

| Gate | Evidence |
|---|---|
| Independent coverage | 60 documents, 25 candidates, four verified copies, 21 distinct sources, 35 other-criterion exclusions. Zero delivered and processed at publication. Five batches. One failure left 20 processed and five failed. After reopening, retry and acknowledgment replay reached 25 processed with no current failures. Four concurrent identical acknowledgments produced one transition. |
| Graph and durability | Real async SQLite saver, separate local ledger and fresh subprocesses. A pinned artifact interrupt resumed on retry. Forced process exit after external commit and before checkpoint, ordinary recovery, completed replay and duplicate resume produced one publication and zero deliveries. Cancellation, retry limit, changed bytes, denied access and tampered scope tested. |
| Exceptions and regression | Missing page, unclassified source and pending file remained three unresolved documents with only two units. Empty scope, split units, invalid IDs, duplicate chains, independent C05 and C06 consumers, deferred and reference-only coverage tested. Final isolated Python suite passed 323 tests including 14 Phase 07 cases. No skips, live services, models or applicant data. No TypeScript changes or Node rerun. |

## Paths, symbols and decisions

Under `document-pipeline/src/context_management/`, `coverage.py` adds enumerate_sources, Baseline, Fragment, Source, Disposition, Assignment, Publication, reconcile, report, Counts and Report. `durable.py` adds CoverageStore, LocalLedger and durable_saver. `graph.py` extends run_context_graph with coverage and Resume, wait_for_artifact, verify_coverage and publish_plan. `packing.py` adds Delivery metadata to ContextPackage. `manager.py` adds optional coverage injection, coverage_report and acknowledge. `document-pipeline/requirements-context.txt` pins langgraph-checkpoint-sqlite 3.2.0. `document-pipeline/tests/test_coverage.py`, `docs/context-management/coverage.md` and this handoff capture the gates and usage.

The graph compares all authorized sources against scheduling. The consumer records delivery only after protected hydration. COMPLETE_PLAN certifies planning only. Coverage-enabled callers must use the published status separately from immutable packing metadata. Case saves remain untouched.

## Verification from repository root

Initial `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff`, `git diff --cached --shortstat` and `git diff --cached --check` matched the pending loginfeature merge below. No unmerged paths. 78 staged files, 7,927 insertions and 96 deletions unchanged. Existing staged blank line at parallel_convert.py:140 remains. `git diff --check` clean. Prior unstaged requirements include and untracked work preserved.

Phase 06 prerequisite run passed 18 tests.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_packing.py -q --tb=short
```

The isolated environment lacked the SQLite saver. The first download hit sandbox error 10013. Approved rerun installed langgraph-checkpoint-sqlite 3.2.0, aiosqlite 0.22.1 and sqlite-vec 0.1.9 alongside the existing pins.

```powershell
Set-Location document-pipeline; $env:UV_PYTHON_INSTALL_DIR="$PWD\build\python"; $env:UV_CACHE_DIR="$PWD\build\uv-cache"; .\build\context-tools\bin\uv.exe pip install --python build/context-env/Scripts/python.exe langgraph-checkpoint-sqlite -r requirements-context.txt
```

The first focused run with `-x` exposed a fixture capacity that created an extra profile-only batch. Added 20 synthetic tokens for two fields. All nine initial focused tests passed. Additional cases ran in the full suite.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_coverage.py -q --tb=short -x
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_coverage.py -q --tb=short
```

Full regression passed 322 tests, then 323 after adding protected recovery revalidation and exercising both deferral modes through the graph.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

Final merge check.

```powershell
git branch --show-current; git rev-parse HEAD MERGE_HEAD; git ls-files -u; git diff --stat; git diff --cached --shortstat; git diff --cached --check; git diff --check; git status --short --untracked-files=all | Select-Object -Last 41
```

## Risks and next prerequisite

The local adapter is single-host test infrastructure. Production durable mode fails startup until an approved shared saver, scoped derived-artifact store, atomic run claims and authoritative live portal adapters are provided. No distributed guarantee is claimed. Current normalized conversions expose file-level or finer precision according to their supplied locators. The next phase requires its numbered instructions, a verified published plan and an authorized coverage report. No downstream work started.

---

# Context Management handoff · 06 of 10 · 2026-12-22

**PASS · Both offline packing gates.** Stopped at READY_FOR_RECONCILIATION. See [accounting, invocation and serialized example](packing.md).

| Gate | Evidence |
|---|---|
| Packing | Exact fit, one-token overflow, impossible shared base, indivisible groups, duplicate units, redistribution, Unicode, unknown settings and 240 seeded property cases passed. A 32,000 window with 8,000 reserves and a 5,000 shared base packed ten intact 7,000 units into five batches. Each used 19,000 content tokens. Total content cost was 95,000 including 25,000 repeated. |
| Graph | Real compiled select → pack → verify_plan. Forced repack, repeated identical overflow, two-repack exhaustion, oversized item, mandatory policy overflow, exhaustive outstanding source, competing-source dependencies, approved summary expansion, new revision/thread and invalidation passed. Recounted delivery matched the plan. Drift, withdrawal, revocation and replacement blocked. |
| Regression | All 309 isolated Python tests passed, including 18 packing tests. No skips. No TypeScript changes or Node rerun in Phase 06. No live service, applicant data or model calls. |

## Decisions, paths and symbols

Under `document-pipeline/src/context_management/`, `packing.py` adds Overhead, Limits, OfflineTokenizer, count_tokens, Measured, pack, ContextPlan, ContextPackage and PackingError. `planning.py` adds Planning, Payloads, Manifests, Draft, measure, hydrate, plan_batches and verify_batches. `manager.py` adds ContextManager.build_context, iter_packages, expand_reference, repack, Expansion and Revisions. `graph.py` adds pack_node and verify_plan to the same builder with an optional planning service. `selection.py` accepts a trusted Traits.group_ref. `document-pipeline/requirements-context.txt` pins the already installed tiktoken 0.14.0. No shared conversion or Ask build changes.

`document-pipeline/tests/test_packing.py` supplies synthetic ports and deterministic counters. `docs/context-management/packing.md` and this handoff document the contract. The graph persists only safe summaries and handles. The manifest store holds immutable descriptors and decisions. Controls, inventory and required policy repeat. Required originals are never replaced with summaries. Internal retries strictly reduce the additive target. External changes require a new authorized request revision.

## Verification from repository root

Initial `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff`, `git diff --cached --shortstat` and `git diff --cached --check` matched the pending loginfeature merge below. Final recheck showed unchanged HEAD and MERGE_HEAD, zero unmerged paths and the same 78 staged files, 7,927 insertions and 96 deletions. Prior unstaged requirements include and untracked work preserved. `git diff --check` clean. Existing staged blank line at parallel_convert.py:140 remains.

PowerShell blocks start independently. Phase 05 prerequisite suite passed 95 tests.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_selection.py -q --tb=short -x
```

Focused suite initially passed 13 of 14. The repeated-overflow fixture allowed an optional field to drop, which genuinely made progress. Adjusted the fixture to preserve identical batches. Final focused run passed 18 of 18.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_packing.py -q --tb=short
```

Full isolated runs passed 305 and then 309 after additional coverage.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

Serialized example reproduced the 120-token one-batch manifest excerpt.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -c "import asyncio,sys; sys.path.insert(0,'tests'); from test_packing import fixture; f,cm=fixture(1,120); p=asyncio.run(cm.build_context(f.portal.message)); print(p.model_dump_json(include={'schema_version','plan_ref','revision','capacity','attempts','packages','status'},indent=2))"
```

Final merge check.

```powershell
git branch --show-current; git rev-parse HEAD MERGE_HEAD; git ls-files -u; git diff --stat; git diff --cached --shortstat; git diff --cached --check; git diff --check; git status --short --untracked-files=all | Select-Object -Last 41
```

## Risks and next prerequisite

Only synthetic counters ran. Production use requires a provisioned matching offline encoding, validated model window and measured framing, scoped immutable manifests, authoritative payloads, portal supersession and prior conversion lineage. Targeted hydration can reread complete pinned conversions. No production adapter, prompt assembly or provider call was added. The next phase needs its numbered instructions and a verified current ContextPlan with ordered package descriptors and reconciliation dependencies.

---

# Context Management handoff · 05 of 10 · 2026-12-22

**PASS · Both offline selection gates.** Stopped at the external preview. See [selection contracts and decision matrix](selection.md).

| Gate | Evidence |
|---|---|
| Selector | Pure partition, ordering, weights, signal bounds, zero-score requirements, exact text digest, locator deduplication, conflicting versions, separate identities, document links, unresolved assignments, trust validation and policy rejection passed. |
| Compiled graph | All 80 criterion and stage combinations ran via run_context_graph. Authorship assessment includes reviewed facts and synthetic policy, drafting uses approved claims and exhibit links, validation independently reads the original. C05 and C06 have separate obligations for one source. An instruction embedded in synthetic evidence never resolved policy. Network guard and adapter inspection passed. No model calls. |
| Regression | Final Python suite 291 passed including 95 selection tests. Selected Node suite 277 passed. TypeScript and targeted ESLint both exited 0. No skips. |

## Paths and decisions

- `lib/context-management/contract.ts` adds planningStage. `document-pipeline/src/context_management/inventory.py` adds PlanningStage and SelectionStage. Existing v1 and v2 context survey callers keep their behavior. `tests/context-inventory.test.ts` exercises all eight named stages with two confirmed assignments and a proposal.
- Under `document-pipeline/src/context_management/`, `selection.py` defines Config, PROFILES, RULES, Traits, Signals, Descriptor, Batch, Decision, Obligation, Preview, passage and select_context. `candidates.py` defines SelectionServices, Inputs, Projection, Record, Target, Hints, ApprovedPolicy, Release, Selections and collect. `artifacts.py` adds Artifacts.original_digest. `survey.py` adds partition-local missing positions and Survey.unavailable_sources.
- `graph.py` extends the single builder and run_context_graph with injected selection services and nodes resolve_profile, collect_candidates and select. Only authorized reads of the external selection store can resolve the preview. Initial full regression found a source ID in checkpointed unavailable results (290 passed, one failed). Replaced IDs with partition offsets and reran without changing the privacy assertion.
- `document-pipeline/tests/test_selection.py` supplies isolated synthetic doubles, gate tests and preview checks. `docs/context-management/selection.md` and this handoff document the contract and limitations.

## Verification

At root `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff` and `git diff --cached --shortstat` verified the same loginfeature merge recorded below. No unmerged paths. 78 staged files, 7,927 insertions and 96 deletions unchanged. `git diff --check` clean. `git diff --cached --check` retains the pre-existing blank line at parallel_convert.py:140. Prior unstaged requirements include and untracked work preserved.

PowerShell commands each start at repository root. Phase 04 prerequisites passed 27 tests. Survey-only rerun passed nine. Initial focused selection suite passed 89 after fixing the Windows event-loop socket guard and a fixture method collision. Six more cases were included in the final full run.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_artifacts.py tests/test_survey.py -q --tb=short
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_survey.py -q --tb=short
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_selection.py -q --tb=short -x
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts tests/context-inventory.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js lib/context-management/inventory.ts tests/fixtures/context-portal.ts tests/context-inventory.test.ts lib/context-management/contract.ts tests/context-contract.test.ts; $LASTEXITCODE
```

## Risks and next prerequisite

The stage policy matrix and optional weights are implementation defaults. No attorney approval is implied. Production use requires authoritative versioned projections, a scoped immutable selection store, an approved release resolver and the Phase 04 conversion lineage prerequisite. Synthetic doubles exercise those ports locally. The artifact reader still decodes complete conversions for targeted reads. This phase produces no final package. The next phase requires its numbered instructions and a digest-verified, authorized Preview with coverage and dependencies.

---

# Context Management handoff · 04 of 10 · 2026-12-22

**PASS · Both offline gates.** Stopped after artifact inspection and deterministic wave reconciliation. [Artifact contract, producer prerequisite and survey behavior](artifact-survey.md).

| Gate | Evidence |
|---|---|
| Artifact adapter | 18 tests cover upstream serialization helpers, synthetic native/scanned/hybrid examples, tables, Unicode, duplicate and malformed records, path and owner failures, missing lineage, stale versions, file-only and partial precision, and revocation during iteration. |
| Graph | Nine survey tests exercise real Send workers, exact barrier keys, replay algebra, conflict, dropped partitions, bounded exhaustion and transient and permanent errors. Measured peak three with concurrency three. Reversed completion order and a retried read produced identical digests. All 200 unknown-cost sources reconciled in 50 waves with UNVERIFIABLE and INCOMPLETE, never a false success. |
| Regression | Final isolated Python 3.12 suite 196 passed and selected Node suite 276 passed. No skips. No AWS, model, Firebase or live service. No TypeScript edits, typecheck or lint run in this phase. |

## Paths, symbols and decisions

- `document-pipeline/src/context_management/artifacts.py` adds OutputPin, Receipt, SourcePin, Reader, FixtureReader, S3Reader, ArtifactStore, Artifacts and ArtifactError. `units.py` adds Location, Cell, Unit, Document and decode_outputs. Read protected pinned outputs only. Use a single canonical representation per source.
- `document-pipeline/src/context_management/survey.py` adds partition, merge_results, Survey, dispatch, sends, inspect_partition and reconcile_wave. `graph.py` extends the existing compiled builder and run_context_graph with store, max_concurrency and max_waves. Results are scoped digest/count summaries. v1 is unchanged. v2 now proceeds past INVENTORIED, with explicit incomplete inspection when no lineage is available.
- `document-pipeline/tests/test_artifacts.py` and `test_survey.py` are new. `document-pipeline/tests/test_inventory.py` now checks the expanded graph history and unresolved v2 transport. `docs/context-management/artifact-survey.md` and this handoff document phase 04. No dependency, ingestion producer, UI or storage schema changes.

## Verification and baseline

At root `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff` and `git diff --cached --shortstat` verified loginfeature HEAD a0836d5bda5c3d8d28c7da955a06d53787d9601e, MERGE_HEAD 10f69c6ad38d2a97f287d715619e10dd90dbb020, no unmerged paths and the prior unstaged 02 requirements-dev.txt include. The 78 staged files, 7,927 insertions and 96 deletions were unchanged on recheck. `git diff --cached --check` still reports the pre-existing blank line at parallel_convert.py:140. `git diff --check` clean. Prior untracked instructions, files and documents preserved.

PowerShell blocks each start at repository root. Phase 03 prerequisites passed 11 Node and 11 Python inventory tests.

```powershell
node --experimental-strip-types --test tests/context-inventory.test.ts | Select-Object -Last 8
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_inventory.py -q
```

During implementation the older graph-history assertion ended at inventory and the new issue assertion assumed checkpoint tuples stayed tuples. Updated tests to exercise dispatch and normalize the saver list representation. Final focused tests passed 27 of 27. Independent graph import confirmed absence of AWS, worker and retrieval imports.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_artifacts.py tests/test_survey.py -q --tb=short
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -c "import sys; sys.path.insert(0,'src'); from context_management.graph import build_context_graph; assert not {'boto3','worker','rag_store','ask_api','indexer','textract_pages','chunker','vector_s3'}.intersection(sys.modules); print('isolated graph import PASS')"
```

Full regression used the existing Windows workaround for Lambda /tmp. The temporary T: mapping was removed in finally and `subst.exe` confirmed cleanup.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts tests/context-inventory.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE
```

## Open risks and next prerequisite

Producer-backed tests exercise actual serialization, with simulated document and OCR inputs. Only synthetic fixtures have trusted original-to-output receipts. Current worker reads by mutable key and lacks the pinned conversion record described in the artifact contract. Do not infer missing lineage from a report, search, upload or timing record. The adapter's 32 MiB per-source limit, 256 KiB partition target and four-partition wave are local design choices. No live capacity claim. Shared durable claims, the authenticated resolver and restart-safe reconstruction of the invocation-local partition index are still deployment prerequisites. Verify the compiled graph, pinned receipts and current tests against the next numbered instruction before proceeding. No phase 05 work started.

---

# Context Management handoff · 03 of 10 · 2026-12-22

**PASS · Both local gates.** Stopped at inventory. [Protocol, authority and deployment limits](inventory-v2.md).

| Gate | Observed result |
|---|---|
| Authorized portal manifest | 11 inventory tests using in-memory SQLite and a private page store. Included 200 attachments in eight pages, nested folders, identical copies, R2, pending and missing text, replacement mid-read, tombstones, revoked consent, attorney reassignment, no role bypass and no case writes. Three mismatched scan pairs fail stale. |
| Compiled graph | 11 inventory tests in Python. TS-generated bytes traversed validate_scope, bind_snapshot and inventory. Checked 51 sources across offsets 0, 25 and 50, mixed availability, empty versus denied, altered pages, distinct criterion threads, same-revision version drift, atomic conflicts and checkpoint sanitization. |
| Regression | Final Python suite 169 passed and selected Node suite 276 passed, zero skips. TypeScript and targeted lint exit 0. No live service, deployment or database migration. |

## Decisions and changed paths

- `lib/context-management/contract.ts` adds inventoryMessage, inventoryAssignment, inventorySnapshot, inventoryObservation and artifactReceipt. `lib/context-management/inventory.ts` adds InventoryContext, ManifestStore and buildInventoryJob with resolveRun, readAuthorized and readPage. context.v2 represents zero to 200 scoped originals. A null folder selects the whole personal case. Current case attachments and scoped object metadata are authoritative. Keep v1 behavior for the existing single-source contract.
- `document-pipeline/src/context_management/inventory.py` adds InventoryMessage, Snapshot, InventoryItem, Page, Binding, ManifestResolver, Claims, LocalClaims and StaleSnapshot. `document-pipeline/src/context_management/graph.py` extends the same compiled graph and runner with InventoryPortal, inventory and count/digest channels. A shared atomic claim precedes v2 invocation. No body or raw case identity enters the checkpoint.
- `tests/context-inventory.test.ts`, `tests/fixtures/context-portal.ts`, `document-pipeline/tests/test_inventory.py` and `document-pipeline/tests/fixtures/context-v2.json` provide synthetic tests and transport. `docs/context-management/inventory-v2.md` and this handoff document the decisions. No dependency changes in 03.

## Verification

From the root, `git status --short --untracked-files=all`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff` and `git diff --cached --shortstat` confirmed loginfeature, HEAD a0836d5bda5c3d8d28c7da955a06d53787d9601e and pending MERGE_HEAD 10f69c6ad38d2a97f287d715619e10dd90dbb020. No unmerged paths. Staged 78 files, 7,927 insertions and 96 deletions unchanged. The sole unstaged tracked change remains the 02 requirements-dev.txt include. Existing untracked work preserved. `git diff --cached --check` retains the baseline blank line at parallel_convert.py:140. `git diff --check` clean.

PowerShell blocks each start from the repository root. Phase 02 prerequisite verification passed 32 Node and 44 Python tests.

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts | Select-Object -Last 8
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/test_context.py -q
```

Inspected app/api/case/route.ts readLimitedBody, lib/validation.ts and evidence-storage.ts attachment limit. Confirmed 1 MiB save and 200 documents. The manifest is stored separately. Generated the pinned fixture from the following stdout using JSON indentation.

```powershell
node --experimental-strip-types --input-type=module -e "import {transport} from './tests/fixtures/context-portal.ts'; console.log(JSON.stringify(await transport(2,true)))"
```

During implementation the initial typecheck flagged an implicit array type, and a schema assertion looked for properties on the Pydantic wrapper. Explicitly typed the page array and tested LangGraph get_input_jsonschema. Both resolved. Final commands ran successfully.

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts tests/context-inventory.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js lib/context-management/inventory.ts tests/fixtures/context-portal.ts tests/context-inventory.test.ts lib/context-management/contract.ts tests/context-contract.test.ts; $LASTEXITCODE
```

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

The isolated Windows mapping gives existing Lambda tests a temporary /tmp directory. `subst.exe` confirmed cleanup. The full local run included the real Node subprocess bridge. Python-only CI can skip that bridge without portal dependencies, with pinned transport tests retained.

## Remaining prerequisites

LocalClaims requires a shared instance and is process-local. Live hosting still requires a shared atomic run registry, durable saver, authenticated resolver bindings and a private immutable manifest store. Current AWS outputs alone do not supply verified derivative receipts. Existing status or an unclassified item is insufficient to claim readiness. Application-generated reports and known derivative origins are excluded. Manual reuploads without provenance cannot be identified reliably. Optimistic checks can miss changes reversed between reads. Before later work verify both v2 suites, keep live access checks and stable pins, and read the next numbered instructions. No phase 04 implementation.

---

# Context Management handoff · 02 of 10 · 2026-12-22

**PASS · Contract and graph foundation.** Stopped at BOUND_ONLY. No deployment, production events, new route, inventory implementation or phase 03 work.

| Gate | Evidence |
|---|---|
| Cross-language | 32 Node contract tests, 44 Python context tests including the direct Node stdout → Python pipe. Both validators accept identical compact UTF-8 and reject the 30 shared mutations. Includes unknown fields, identity, scope, replacement, nullable precision and Unicode cases. |
| Graph | Real LangGraph 1.3.5 compiled with injected InMemorySaver. History shows START → validate_scope → bind_snapshot → END for BOUND_ONLY and changed bytes STALE. Denied ends after validate_scope with zero protected loads. Unsupported private version terminates in bind_snapshot. Tests read checkpoints, inspect saved writes, exercise revocation and separate threads by request revision. |
| Regression | Final Windows CPython 3.12.16 suite 158 passed, no skips. Selected Node 25 suite 265 passed, no skips. TypeScript and targeted ESLint exit 0. No live AWS/Firebase, model, build or deployment test. |

## Decisions, symbols and changed paths

- [Protocol and authority](contract-v1.md) documents the private resolver and queue separation. `lib/context-management/contract.ts` exports CONTEXT_VERSION, contextMessage, contextSnapshot, ContextSnapshot and serializeContextJob. Reuses Zod evidence IDs, revision limits and criterion enum. `tests/context-contract.test.ts` uses existing CI discovery.
- `document-pipeline/src/context_management/` contains `__init__.py`, `contract.py` (Message, ContextRequest, SourceLocator, Artifact, Source, Selection, Policy), `models.py` (ExternalReference, Item, Issue, SelectionDecision, Budget, Package, Coverage, Plan) and `graph.py` (ContextInput, ContextState, ContextOutput, Portal, Invocation, thread_id, validate_scope, bind_snapshot, build_context_graph, run_context_graph).
- `document-pipeline/requirements-context.txt` pins graph 1.3.5, checkpoint 4.4.1 and direct validation dependency Pydantic 2.14.4. `document-pipeline/requirements-dev.txt` includes it for CI. No shared image or zip dependency changed. `document-pipeline/tests/test_context.py` and `document-pipeline/tests/fixtures/context-v1.json`, `context-invalid.json` hold synthetic checks. This handoff and contract-v1.md are the only documentation changes in 02.
- Runtime signatures inspected locally and compared with [Graph API](https://reference.langchain.com/python/langgraph/graph/state/StateGraph), [Runtime](https://reference.langchain.com/python/langgraph/runtime/Runtime) and [checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers). StateGraph accepts context_schema/input_schema/output_schema, compile accepts checkpointer, ainvoke accepts context, aget_state accepts config. No LangSmith account required.

## Commands and outcomes

Each PowerShell block begins at repository root. Before edits `git status --short`, `git branch --show-current`, `git rev-parse HEAD MERGE_HEAD`, `git ls-files -u`, `git diff --stat`, `git diff --cached --shortstat` confirmed the same loginfeature merge and hashes as phase 01, no unmerged paths, no unstaged tracked edits and the same 78 staged files. `git diff --cached --check` still reported the pre-existing blank line at parallel_convert.py:140. Phase 01 documents and tests present. Untracked phase instructions preserved, including 03-inventory.txt observed during work.

Initial sandbox PyPI access was denied. Approved dependency downloads used isolated ignored build paths. The Python installation command below ran before adding the dev include. Pinned versions confirmed after installation.

```powershell
python -m pip index versions langgraph | Select-Object -First 1; python -m pip index versions langgraph-checkpoint | Select-Object -First 1; python -m pip install --target document-pipeline/build/context-tools uv
Set-Location document-pipeline; $env:UV_PYTHON_INSTALL_DIR="$PWD\build\python"; $env:UV_CACHE_DIR="$PWD\build\uv-cache"; $uv='.\build\context-tools\bin\uv.exe'; & $uv venv --python 3.12 build/context-env; if ($LASTEXITCODE -eq 0) { & $uv pip install --python build/context-env/Scripts/python.exe langgraph==1.3.5 langgraph-checkpoint==4.4.1 pytest -r requirements-dev.txt }
```

```powershell
document-pipeline\build\context-env\Scripts\python.exe -c "import inspect, pydantic; from langgraph.graph import StateGraph; from langgraph.graph.state import CompiledStateGraph; from langgraph.runtime import Runtime; from langgraph.checkpoint.memory import InMemorySaver; print(pydantic.__version__); [print(i.__name__,list(inspect.signature(i).parameters)) for i in (StateGraph, StateGraph.compile, StateGraph.add_conditional_edges, Runtime, CompiledStateGraph.ainvoke, CompiledStateGraph.aget_state,InMemorySaver)]"
Set-Location document-pipeline; $env:UV_CACHE_DIR="$PWD\build\uv-cache"; .\build\context-tools\bin\uv.exe pip check --python build/context-env/Scripts/python.exe
```

uv 0.14.0 installed 110 packages. The default uv cache lock was inaccessible. Using the isolated cache confirmed all 110 compatible.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; .\build\context-env\Scripts\python.exe -m pytest tests/ -q --tb=short
```

Before implementation 98 passed and 16 failed in test_harness_job and test_worker because the Windows drive lacked Lambda's /tmp. Reproduced FileNotFoundError in both. No worker modifications. Initial graph-history assertions omitted LangGraph's START record. Corrected the assertions to include it. The final full suite below used a temporary unused T: backed by a new ignored directory. This makes /tmp resolve locally. The mapping was removed in finally and `subst.exe` showed no remaining mappings.

```powershell
Set-Location document-pipeline; $env:AWS_EC2_METADATA_DISABLED='true'; $env:AWS_DEFAULT_REGION='us-east-2'; $env:AWS_ACCESS_KEY_ID='synthetic'; $env:AWS_SECRET_ACCESS_KEY='synthetic'; $env:LANGSMITH_TRACING='false'; $env:HF_HUB_OFFLINE='1'; $python="$PWD\build\context-env\Scripts\python.exe"; $tests="$PWD\tests"; $sandbox=New-Item -ItemType Directory -Path "build\test-$([guid]::NewGuid().ToString('N'))"; New-Item -ItemType Directory -Path "$sandbox\tmp" | Out-Null; subst.exe T: $sandbox.FullName; if ($LASTEXITCODE -ne 0) { throw 'mapping failed' }; try { Push-Location T:\; & $python -m pytest $tests -q --tb=short } finally { Pop-Location; subst.exe T: /D }
```

Result 158 passed, including all existing pipeline and Ask/report tests. The direct subprocess check requires both Node and local portal dependencies. Python-only CI can skip that single test while both independent fixture checks remain mandatory.

```powershell
node --experimental-strip-types --test tests/context-contract.test.ts tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-Object -Last 10; $LASTEXITCODE; node node_modules/typescript/bin/tsc --noEmit --incremental false; $LASTEXITCODE; node node_modules/eslint/bin/eslint.js lib/context-management/contract.ts tests/context-contract.test.ts; $LASTEXITCODE
```

Results 265 passed, exit codes 0, 0, 0. `git diff --check` clean. Final branch, HEAD, MERGE_HEAD and staged totals unchanged. Only tracked working-tree delta is the requirements-dev.txt include on top of the pending merge.

## Open dependencies and next prerequisite

The production portal authorization and immutable digest resolver, reviewed policy releases, original-version-to-derived receipt, dedicated installation target and durable saver remain unavailable. Only injected synthetic adapters were exercised. The contract deliberately uses whole-case revision for profile, facts and selection. A null receipt preserves unknown provenance. No plan or verified evidence is returned. Before further implementation verify this phase's pinned environment, fixtures and compiled graph tests against the next numbered instructions. Do not substitute folder listing, reports or hits for authorized sources.

---

# Context Management handoff · 01 of 10 · 2026-12-21

**PARTIAL overall.** Discovery and design are complete. CI-equivalent Python execution remains unverified. No production change, implementation, deployment or phase 02 work.

| Gate | Result | Evidence |
|---|---|---|
| Ingestion contract | PASS for source trace and baseline capture | [Producer matrix and synthetic passage](ingestion-contract.md). Personal D1 membership plus catalog is authoritative. No verified source-version to extraction binding. |
| LangGraph design | PASS for design only | [Runtime map, node channels, bounds and test plan](graph-design.md). One async compiled child, isolated package, local SQLite, separately provisioned durable option. |
| Offline baseline | PARTIAL | 233 selected Node tests passed. Synthetic Python key check passed. Python 3.12 unavailable, alternate environment fails collection. |

## Checkout and scope

From repository root, `git branch --show-current` returned loginfeature. `git rev-parse HEAD MERGE_HEAD` returned `a0836d5bda5c3d8d28c7da955a06d53787d9601e` and `10f69c6ad38d2a97f287d715619e10dd90dbb020`. Merge pending. `git ls-files -u` empty. `git status --short` initially showed 28 modified and 50 added staged paths, plus untracked 01-audit.txt. `git diff --stat` empty. `git diff --cached --shortstat` reported 78 files, 7,927 insertions, 96 deletions. `git diff --cached --check` flagged existing extra blank line at document-pipeline/src/parallel_convert.py:140. Left untouched. No root or docs AGENTS.md or previous context handoff found.

Only new paths are `docs/context-management/ingestion-contract.md`, `docs/context-management/graph-design.md` and `docs/context-management/handoff.md`. No public symbols added. ContextGraph and node names are proposals. Existing boundaries include evidenceStorageDependencies, handleDirectUpload, handleEvidenceUpload, parse_upload_key, derived_key, chunk_records, harness_job.run, ask_api.handler and buildManifest. The two case systems remain separate.

## Reproducible baseline

Commands below are PowerShell from the root unless marked otherwise. `node -v` returned v25.0.0, different from Node 22 in .github/workflows/ci.yml and deploy.yml. Selected local tests used existing dependencies. Live Firebase, AWS, build, deployment and full npm test were excluded.

```powershell
node --experimental-strip-types --test tests/evidence-*.test.ts tests/harness-documents.test.ts tests/drive-*.test.ts tests/integration-*.test.ts tests/processing-pipeline.test.ts tests/account-consent.test.ts tests/case-request.test.ts tests/attorney-portal.test.ts tests/domain.test.ts tests/s3-presign.test.ts 2>&1 | Select-String 'fail|✖|ℹ|Error:' | Select-Object -Last 25
$LASTEXITCODE
```

Exit 0, 233 passed, zero failed, skipped or cancelled. Includes direct parallel completion and replay, storage CAS and cleanup, Drive roots/pagination, account withdrawal, assignment, processing events, signed Ask and folder requests, v1 provenance, leases and capacity. Simulated storage failure log messages were expected.

```powershell
py -0p
python -V
python -m pip list | rg 'pytest|docling|boto|langgraph|pymupdf'
Set-Location document-pipeline
py -3.12 -m pytest tests/ -v
$env:AWS_EC2_METADATA_DISABLED='true'
python -B -m pytest -p no:cacheprovider tests/test_vector_s3.py -q
```

Launcher listed 3.13 and rejected 3.12 before pytest. Default python was 3.14.7, pytest 9.1.1, pytest-asyncio 1.4.0. Alternate single-file probe stopped at import of rag_store with ModuleNotFoundError for boto3. Zero Python pytest tests executed. These are environment gaps. No Python regression determination possible.

The exact CI setup from `.github/workflows/document-pipeline-aws.yml` is Ubuntu, actions/setup-python 3.12, working directory document-pipeline, `pip install -r requirements-dev.txt` then `pytest tests/ -v`. Neither CI step ran here. Use an isolated 3.12 environment with dependencies and cached tokenizer assets available offline. `tests/conftest.py` defaults VECTOR_STORE to opensearch, test_vector_s3 switches explicitly. Disable credential discovery and external calls. Docker selftest_build.py is a separate image build gate, also skipped.

Source tests reviewed include test_worker (parse_portal_upload_key and per-upload derived isolation), test_pipeline (page windows, overlap and recovery), test_classify, test_parallel_convert, test_textract, test_harness_job (subfolders, failure status and worker routing), test_ask_api, test_rag and test_vector_s3. These mock-based contracts do not establish deployed access or conversion completeness.

Standalone synthetic check from repository root using default Python, exit 0 and PASS. No file or service input.

```powershell
python -B -c "import sys,hashlib,json; sys.path.insert(0,'document-pipeline/src'); import evidence_paths as p; h=lambda b:hashlib.sha256(b.encode()).hexdigest(); j=lambda x:h(json.dumps(x,separators=(',',':'))); u='user-demo'; c='case-demo'; f=j([c,'f-demo']); a=j([u,c,'00000000-0000-4000-8000-000000000001']); k=f'users/{h(u)}/Awards/files/{f}/upload-{a}-note.pdf'; i=p.parse_upload_key(k); assert i['file_id']==a and i['folder_id']==f and i['case']=='Awards' and i['user_id']==h(u); assert p.derived_key(i,'chunks.jsonl')=='derived/'+i['folder']+'upload-'+a+'/chunks.jsonl'; assert p.parse_upload_key('quarantine/'+a) is None; print('PASS')"
```

Documentation check from root verified relative Markdown links, table widths and whitespace. All three files passed. Final `git status --short --untracked-files=all` showed only the three new documents beyond the starting state. Staged totals and merge heads remained unchanged.

```powershell
node -e "const fs=require('fs'),d='docs/context-management/';for(const f of fs.readdirSync(d)){const s=fs.readFileSync(d+f,'utf8');if(/[ \t]+$/m.test(s)||s.includes('\u00a7')||s.includes('\ufffd'))throw Error(f);for(const m of s.matchAll(/\]\(([^)]+\.md)\)/g))fs.accessSync(d+m[1]);let n=0;for(const l of s.split('\n')){if(!l.startsWith('|')){n=0;continue}const c=l.split('|').length;if(n&&n!==c)throw Error(l);n=c}console.log(f,'PASS')}"
```

## Remaining prerequisites

- First restore the isolated CI Python baseline and confirm dependency compatibility. Verify these three documents and the phase 02 instruction before any implementation. No LangGraph package or tests were added in discovery.
- The smallest offline path uses synthetic portal decisions and pinned processed artifacts. Production would need a portal resolver with live checks at every access, original-to-derived generation proof, scoped request ownership, approved policy and budget releases, fenced idempotent delivery and a durable saver for cross-worker resume. No such contracts are assumed.
- Existing uploads, generated PDFs, predictions and ranked snippets cannot establish verified passages. Replacements, moves, late deletes, unpinned page copies and partially written generations must fail closed. Keep folder reports, Ask, v1 and their packaging unchanged.

Stop at phase 01.
