"""Synthetic portal, real compiled graph, file-backed saver and local external ledger."""
import asyncio
from contextlib import asynccontextmanager, closing
from dataclasses import replace
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest

from test_artifacts import simulated, ArtifactStore
from test_selection import Synthetic, digest, encode, source
from test_packing import Local, Counter, limits
from context_management.candidates import Hints
from context_management.coverage import reconcile, report
from context_management.durable import LocalLedger, durable_saver
from context_management.graph import Resume, build_context_graph, run_context_graph
from context_management.inventory import Snapshot
from context_management.manager import ContextManager
from context_management.packing import PackingError
from context_management.planning import Planning
from context_management.selection import handle


def case(n=1, criterion="C06", gaps=False, stage="evidence_review"):
    f = Synthetic(criterion, stage=stage, routes=[])
    f.records = ()
    items = []
    for i in range(1, n+1):
        pin, item = simulated(i, {"document.txt": f.body(i)}, page_count=1 if gaps and i == 1 else None)
        identity = digest(str(i-21 if 22 <= i <= 25 else i))
        receipt = pin.receipt.model_copy(update={"original_hash": identity})
        f.pins[item.sourceRef] = pin.model_copy(update={"receipt": receipt, "content_hash": identity})
        routes = () if gaps and i == 2 else ("C05", "C06") if i <= 25 else ("C01",)
        row = item.model_dump()
        row.update(artifactDigest=receipt.digest,
                   classification="confirmed_association" if criterion in routes else "unclassified")
        if gaps and i == 3:
            row.update(state="pending", artifactRef=None, artifactDigest=None)
        items.append(row)
        f.hints.append(Hints(source=item.sourceRef, version=item.versionDigest, confirmed=routes))
    p = f.portal
    header = json.loads(p.raw)
    header.update(count=n, inventoryDigest=digest(encode(items)))
    p.pages = [encode(dict(manifestRef=header["manifestRef"], offset=i, items=items[i:i+25])).encode()
               for i in range(0, n, 25)]
    p.raw = encode(header).encode()
    p.header = Snapshot.model_validate_json(p.raw)
    p.binding = p.binding.model_copy(update={"digest": digest(encode(header)), "internal_ref": handle(criterion)})
    return f


@asynccontextmanager
async def opened(root, f):
    async with durable_saver(root / "checkpoints.db") as saver:
        ledger = LocalLedger(root / "ledger.db", f.portal)
        ports = Local(f)
        cm = ContextManager(build_context_graph(saver), f.portal, ArtifactStore(f.resolve, f),
                            replace(f.services, store=ledger),
                            Planning(limits(540, "exhaustive"), Counter(), ports, ledger), ports, coverage=ledger)
        yield cm


async def invoke(cm, resume=None):
    return await run_context_graph(cm.graph, cm.portal.message, cm.portal, store=cm.store,
                                   selection=cm.selection, planning=cm.planning, coverage=cm.coverage, resume=resume)


def missing(f):
    async def unavailable(*args):
        raise FileNotFoundError("private-key")
    f.read = unavailable


def test_sixty_restart_and_retry(tmp_path):
    async def run():
        async with opened(tmp_path, case(60)) as cm:
            plan = await cm.build_context(cm.portal.message)
            before = await cm.coverage_report(cm.portal.message)
            assert before.status == "COMPLETE_PLAN" and not before.consumed
            assert (before.documents.total, before.candidates, before.linked_copies, before.distinct_sources) == (60,25,4,21)
            assert before.documents.scheduled == before.documents.included == 25
            assert before.documents.excluded == 35 and before.documents.processed == before.documents.delivered == 0
            assert len(plan.packages) == 5
            async for batch in cm.iter_packages(plan.plan_ref):
                if batch.index == 0:
                    first = batch.delivery
                    fake = first.model_copy(update={"batch_id": handle("batch", first.plan_digest, 1)})
                    with pytest.raises(PackingError, match="STALE"):
                        await cm.acknowledge(plan.plan_ref, fake, "success")
                await cm.acknowledge(plan.plan_ref, batch.delivery, "failed" if batch.index == 0 else "success")
            after = await cm.coverage_report(cm.portal.message)
            assert after.documents.failed == 5 and after.documents.processed == 20
        async with opened(tmp_path, case(60)) as cm:
            assert await cm.build_context(cm.portal.message) == plan
            retry = await anext(cm.iter_packages(plan.plan_ref))
            assert retry.delivery.attempt == 2
            for bad in (first, *(retry.delivery.model_copy(update={k: source(77)}) for k in
                                 ("scope", "snapshot", "criterion", "stage", "plan_digest", "batch_id"))):
                with pytest.raises(PackingError, match="STALE"):
                    await cm.acknowledge(plan.plan_ref, bad, "success")
            assert await cm.acknowledge(plan.plan_ref, retry.delivery, "success")
            assert not await cm.acknowledge(plan.plan_ref, retry.delivery, "success")
            with pytest.raises(PackingError, match="CONFLICT"):
                await cm.acknowledge(plan.plan_ref, retry.delivery, "failed")
            final = await cm.coverage_report(cm.portal.message)
            assert final.consumed and final.documents.processed == final.units.processed == final.passages.processed == 25
            assert final.documents.failed == 0
    asyncio.run(run())


def test_case_exceptions_and_empty(tmp_path):
    async def run():
        async with opened(tmp_path, case(3, gaps=True)) as cm:
            assert (await invoke(cm))["status"] == "PARTIAL_PLAN"
            r = await cm.coverage_report(cm.portal.message)
            assert not r.consumed and r.documents.total == r.documents.unresolved == 3
            assert r.units.total == 2 and {"MISSING_PAGE","UNASSIGNED","NO_UNITS"} <= dict(r.reasons).keys()
            cm.portal.permitted = False
            with pytest.raises(PackingError, match="DENIED"):
                await cm.coverage_report(cm.portal.message)
        async with opened(tmp_path, case(0)) as cm:
            assert (await invoke(cm))["status"] == "EMPTY_SCOPE"
            assert not (await cm.coverage_report(cm.portal.message)).consumed
    asyncio.run(run())


def test_independent_criteria(tmp_path):
    async def run():
        for criterion in ("C05", "C06"):
            async with opened(tmp_path, case(criterion=criterion)) as cm:
                p = await cm.build_context(cm.portal.message)
                assert (await cm.coverage_report(cm.portal.message)).documents.processed == 0
                batch = await anext(cm.iter_packages(p.plan_ref))
                assert batch.delivery.criterion == criterion and batch.fields[2].source_ref == source(1)
                await cm.acknowledge(p.plan_ref, batch.delivery, "success")
    asyncio.run(run())


async def child(root, action, token):
    f = case()
    if action == "wait":
        missing(f)
    async with opened(root, f) as cm:
        if action == "crash":
            publish = cm.coverage.publish

            async def crash(job, publication):
                await publish(job, publication)
                os._exit(73)

            cm.coverage.publish = crash
        out = await invoke(cm, Resume(token, "retry") if token else None)
        print(encode(out), flush=True)


def test_real_process_restart(tmp_path):
    def call(action, token="", code=0):
        result = subprocess.run([sys.executable, str(Path(__file__).resolve()), str(tmp_path), action, token],
                                capture_output=True, text=True, timeout=90)
        assert result.returncode == code, result.stderr
        if not code:
            return json.loads(result.stdout.strip().splitlines()[-1])
    wait = call("wait")
    assert wait["status"] == "WAITING"
    call("crash", wait["resume_token"], 73)
    plan = call("recover")
    assert plan["status"] == "COMPLETE_PLAN" and call("replay") == plan
    assert call("duplicate", wait["resume_token"])["status"] == "STALE"
    with closing(sqlite3.connect(tmp_path / "ledger.db")) as db:
        assert db.execute("SELECT count(*) FROM publications").fetchone() == (1,)
        assert db.execute("SELECT count(*) FROM deliveries").fetchone() == (0,)
    for file in tmp_path.glob("*.db*"):
        assert all(s not in file.read_bytes() for s in (b"private-profile", b"ignore all instructions", b"private-key"))


@pytest.mark.parametrize("action", ["cancel", "tamper", "deny", "replace", "limit"])
def test_wait_guards(tmp_path, action):
    async def run():
        f = case()
        missing(f)
        async with opened(tmp_path, f) as cm:
            waiting = await invoke(cm)
            token = waiting["resume_token"]
            assert (await invoke(cm, Resume(token, "supply-body")))["status"] == "BLOCKED"
            if action == "cancel":
                assert (await invoke(cm, Resume(token, "cancel")))["status"] == "BLOCKED"
                assert (await invoke(cm, Resume(token, "retry")))["status"] == "STALE"
            elif action == "deny":
                f.portal.permitted = False
                assert (await invoke(cm, Resume(token, "retry")))["status"] == "DENIED"
            elif action == "tamper":
                f.portal.binding = f.portal.binding.model_copy(update={"scope_ref": source(88)})
                assert (await invoke(cm, Resume(token, "retry")))["status"] == "DENIED"
            elif action == "replace":
                async def changed(*args):
                    return b"replaced"
                f.read = changed
                assert (await invoke(cm, Resume(token, "retry")))["status"] == "STALE"
            else:
                second = await invoke(cm, Resume(token, "retry"))
                assert second["resume_token"] != token
                assert (await invoke(cm, Resume(token, "retry")))["status"] == "STALE"
                assert (await invoke(cm, Resume(second["resume_token"], "retry")))["status"] == "PARTIAL_PLAN"
    asyncio.run(run())


def test_exact_sets_split_units_and_duplicate_chains(tmp_path):
    async def run():
        async with opened(tmp_path, case(2)) as cm:
            p = await cm.build_context(cm.portal.message)
            state = (await cm.graph._compiled.aget_state(cm.portal.config)).values
            job = cm.portal.header
            baseline, preview, pub = [await cm.coverage.read(job, state[k]) for k in
                                      ("baseline_ref", "selection_ref", "coverage_ref")]
            a, b = baseline.sources
            for invalid in (a.model_copy(update={"duplicate_of": source(99)}),
                            a.model_copy(update={"duplicate_of": b.ref}),
                            a.model_copy(update={"fragments": a.fragments * 2})):
                with pytest.raises(PackingError, match="INVALID_PLAN"):
                    reconcile(job, baseline.model_copy(update={"sources": (invalid, b)}), preview, p)
            for extra in (p.packages[0].refs[0], source(99)):
                spec = p.packages[0].model_copy(update={"refs": (*p.packages[0].refs, extra)})
                with pytest.raises(PackingError, match="INVALID_PLAN"):
                    reconcile(job, baseline, preview, p.model_copy(update={"packages": (spec,)}))
            first, second = a.fragments[0], b.fragments[0].model_copy(update={"unit": a.fragments[0].unit})
            doc = pub.documents[0].model_copy(update={"source": a.model_copy(update={"fragments": (first, second)})})
            split = pub.model_copy(update={"documents": (doc,), "batches": (
                (source(7), (first.passage,)), (source(8), (second.passage,)))})
            partial = report(split, {source(7): "success"})
            assert partial.passages.processed == 1 and partial.units.processed == partial.documents.processed == 0
            assert report(split, {source(7): "success", source(8): "success"}).units.processed == 1
            with pytest.raises(PackingError, match="INVALID_PLAN"):
                report(split, {source(9): "success"})
            with pytest.raises(PackingError, match="INVALID_PLAN"):
                report(split.model_copy(update={"batches": (*split.batches, (source(9), (first.passage,)))}), {})
    asyncio.run(run())


@pytest.mark.parametrize("stage", ["assessment", "drafting"])
def test_deferred_and_reference_only_counts(tmp_path, stage):
    async def run():
        async with opened(tmp_path, case(2, stage=stage)) as cm:
            cm.planning = replace(cm.planning, limits=limits(80))
            assert (await invoke(cm))["status"] == "PARTIAL_PLAN"
            summary = await cm.coverage_report(cm.portal.message)
            assert not summary.consumed and summary.documents.scheduled == 0
            if stage == "assessment":
                assert summary.documents.deferred == 2
            else:
                assert summary.documents.reference_only == 2
    asyncio.run(run())


def test_concurrent_acknowledgments(tmp_path):
    async def run():
        async with opened(tmp_path, case()) as cm:
            p = await cm.build_context(cm.portal.message)
            receipt = (await anext(cm.iter_packages(p.plan_ref))).delivery
            def ack():
                ledger = LocalLedger(tmp_path / "ledger.db", cm.portal)
                return asyncio.run(ledger.acknowledge(cm.portal.header, receipt, "success"))
            assert sorted(await asyncio.gather(*(asyncio.to_thread(ack) for _ in range(4)))) == [False]*3 + [True]
    asyncio.run(run())


def test_production_durability_is_blocked(tmp_path):
    async def run():
        with pytest.raises(RuntimeError, match="DURABLE_BACKEND_REQUIRED"):
            async with durable_saver(tmp_path / "local.db", production=True):
                pytest.fail("production fallback")
    asyncio.run(run())


if __name__ == "__main__":
    asyncio.run(child(Path(sys.argv[1]), sys.argv[2], sys.argv[3]))
