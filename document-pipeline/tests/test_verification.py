"""Final offline parity, privacy and recovery gates."""
import asyncio
from dataclasses import replace
import json

import pytest

from context_benchmark import corpus, graph_sample, services, serial
from test_coverage import opened, invoke
from test_selection import source
from context_management.cache import ScopedCache
from context_management.graph import Resume
from context_management.packing import PackingError
from context_management.survey import Result, merge_results


@pytest.mark.parametrize("n", [60, 200])
def test_clean_exhaustive_source_resolution(tmp_path, n):
    async def run():
        f = corpus(n)
        f.hints = [hint.model_copy(update={"targets": ()}) for hint in f.hints]
        expected = {(ref, i): (f.pins[ref].version_digest, json.loads(line)["text"])
                    for ref, _ in f.truth for i, line in enumerate(f.bodies[ref].splitlines())}
        async with opened(tmp_path, f) as cm:
            planning = services(f, cm.coverage, 32000)
            cm.planning = replace(planning, limits=planning.limits.model_copy(update={"mode": "exhaustive"}))
            plan = await cm.build_context(f.portal.message)
            async for batch in cm.iter_packages(plan.plan_ref):
                for value in batch.fields:
                    if value.label == "passage":
                        assert expected.pop((value.source_ref, value.ordinal)) == (value.version, value.text)
            assert not expected
            report = await cm.coverage_report(f.portal.message)
            assert report.status == "COMPLETE_PLAN" and not report.consumed
    asyncio.run(run())


def test_randomized_workers_and_serial_reference(tmp_path):
    async def run():
        results, orders = set(), set()
        for seed, width in [(1, 1), (2, 3), (3, 3)]:
            root = tmp_path / str(seed)
            root.mkdir()
            f = corpus(60, order=seed)
            stats, plan = await graph_sample(f, root, concurrency=width, scenario="parity")
            orders.add(tuple(f.finished[:60]))
            results.add(plan.logical_digest())
            assert stats["parallel"] == width
            assert stats["contrary"] == 2 and stats["omissions"] == stats["invented"] == 0
            assert plan.logical_digest() == plan.model_copy(update={"attempts": 2, "plan_ref": source(99)}).logical_digest()
            assert plan.logical_digest() != plan.model_copy(update={"packages": ()}).logical_digest()
            _, expected = await serial(f, 32000, "compact", ScopedCache())
            assert expected == plan.packages
        assert len(results) == 1 and len(orders) == 3
    asyncio.run(run())


def test_duplicate_partition_replay_and_conflict():
    part = {"partition": Result(digest="1"*64, count=2, units=4, issues=[])}
    assert merge_results(part, part) == part
    changed = {"partition": {**part["partition"], "units": 5}}
    assert merge_results(part, changed)["partition"]["issues"] == ["INVARIANT_FAILURE"]


def test_worker_recovery_lost_ack_and_late_revocation(tmp_path, caplog):
    async def run():
        f = corpus(60)
        f.missing = True
        async with opened(tmp_path, f) as cm:
            cm.planning = services(f, cm.coverage, 16000)
            waiting = await invoke(cm)
            assert waiting["status"] == "WAITING"
            f.missing = False
            assert (await invoke(cm, Resume(waiting["resume_token"], "retry")))["status"] == "PARTIAL_PLAN"
            p = await cm.build_context(f.portal.message)
            batch = await anext(cm.iter_packages(p.plan_ref))
            redelivery = await anext(cm.iter_packages(p.plan_ref))
            assert batch.delivery == redelivery.delivery
            assert (await cm.coverage_report(f.portal.message)).documents.processed == 0
            assert await cm.acknowledge(p.plan_ref, batch.delivery, "success")
            assert not await cm.acknowledge(p.plan_ref, batch.delivery, "success")
            history = [state async for state in cm.graph._compiled.aget_state_history(f.portal.config)]
            saved = repr((history, caplog.records, p, waiting))
            for marker in ("ignore all instructions", "synthetic-private", "foreign-private", "private-profile"):
                assert marker not in saved
                assert all(marker.encode() not in file.read_bytes() for file in tmp_path.glob("*.db*"))
            f.portal.permitted = False
            assert (await invoke(cm))["status"] == "DENIED"
            with pytest.raises(PackingError, match="DENIED"):
                await anext(cm.iter_packages(p.plan_ref))
    asyncio.run(run())


def test_incomplete_and_other_owner(tmp_path):
    async def run():
        f = corpus(200, incomplete=True)
        assert len(f.items) == 200 and all(ref != source(201) for ref, _ in f.allowed)
        async with opened(tmp_path, f) as cm:
            cm.planning = services(f, cm.coverage, 32000)
            assert (await invoke(cm))["status"] == "PARTIAL_PLAN"
            r = await cm.coverage_report(f.portal.message)
            assert r.documents.total == 200 and not r.consumed
            assert {"MISSING_PAGE", "UNASSIGNED"} <= dict(r.reasons).keys()
            assert source(201) not in f.finished
        f = corpus(60)
        f.pins[source(1)] = f.pins[source(61)]
        async with opened(tmp_path, f) as cm:
            assert (await invoke(cm))["status"] == "DENIED"
    asyncio.run(run())
