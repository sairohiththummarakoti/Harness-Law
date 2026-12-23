"""Scoped cache and replay tests with synthetic, pull-authorized jobs."""
import asyncio
from dataclasses import replace
import json
import sqlite3
from contextlib import closing

import pytest

from test_coverage import case, opened, invoke, missing
from test_packing import Counter, Local, RESERVE, limits
from test_selection import digest, encode, source, record
from context_management.artifacts import ArtifactStore
from context_management.cache import Cost, ScopedCache
from context_management.graph import inspect_context, Resume
from context_management.inventory import Snapshot, StaleSnapshot
from context_management.manager import ContextManager, Expansion
from context_management.packing import PackingError
from context_management.planning import Planning
from context_management.selection import handle


class Meter(Counter):
    cache_version = "synthetic-v1"


def bind(f, **changes):
    p = f.portal
    head = json.loads(p.raw)
    head.update(changes)
    head["snapshotRef"] = handle("snapshot", encode(head))
    p.raw = encode(head).encode()
    p.header = Snapshot.model_validate_json(p.raw)
    p.binding = p.binding.model_copy(update={"digest": digest(encode(head)), "scope_ref": p.header.scopeRef})
    for ref, pin in f.pins.items():
        f.pins[ref] = pin.model_copy(update={"scope_ref": p.header.scopeRef, "snapshot_ref": p.header.snapshotRef})


def manager(f, cache, room=200):
    async def resolve(scope, snapshot, ref):
        assert (scope, snapshot) == (f.portal.header.scopeRef, f.portal.header.snapshotRef)
        return f.pins[ref]
    port = Local(f)
    return ContextManager(f.compiled, f.portal, ArtifactStore(resolve, f), replace(f.services, cache=cache),
                          Planning(limits(room), Meter(), port, port), port)


def award(f):
    page = json.loads(f.portal.pages[0])
    page["items"][1]["classification"] = "unclassified"
    f.hints[1] = f.hints[1].model_copy(update={"confirmed": ("C01",)})
    f.portal.pages[0] = encode(page).encode()
    bind(f, inventoryDigest=digest(encode(page["items"])), revision=f.portal.header.revision+1)


def test_cold_warm_award_revision_and_same_task_other_case():
    async def run():
        cache = ScopedCache()
        f = case()
        cm = manager(f, cache)
        first = await cm.build_context(f.portal.message)
        cold = f.calls[1]
        assert await cm.build_context(f.portal.message) == first
        warm = f.calls[1]-cold
        assert (cold, warm) == (4, 2)
        assert cache.hits == {"Cost": 1, "Batch": 1, "Preview": 1}
        other = case(2)
        award(other)
        plan = await manager(other, cache).build_context(other.portal.message)
        assert plan.plan_ref != first.plan_ref and plan.snapshot_ref != first.snapshot_ref
        assert other.calls == {1: 3, 2: 1} and cache.hits["Cost"] == 2
        assert cache.hits["Preview"] == 1
        another = case()
        bind(another, caseId="other-case", scopeRef=source(99))
        assert another.portal.message == f.portal.message
        p = await manager(another, cache).build_context(another.portal.message)
        assert p.plan_ref != first.plan_ref and another.calls[1] == cold
        assert cache.hits["Cost"] == 2
        assert not any(s in repr(cache._data) for s in ("other-case", "private-profile", "ignore all instructions"))
    asyncio.run(run())


def test_empty_addition_and_concurrent_callers():
    async def run():
        cache = ScopedCache()
        f = case(0)
        for _ in range(2):
            assert (await f.run(selection=replace(f.services, cache=cache)))[0] == "EMPTY_SCOPE"
        assert cache.hits["Preview"] == 1
        a, b = case(), case()
        bind(a, revision=44)
        bind(b, revision=44, scopeRef=source(90))
        x, y = await asyncio.gather(*(manager(c, cache).build_context(c.portal.message) for c in (a,b)))
        assert x.plan_ref != y.plan_ref and cache.hits["Preview"] == 1
        assert a.calls == b.calls == {1: 4}
    asyncio.run(run())


@pytest.mark.parametrize("field", ["profile_version", "reviewer_version", "external_digest", "records"])
def test_projection_drift_blocks_old_delivery(field):
    async def run():
        f, cache = case(), ScopedCache()
        cm = manager(f, cache)
        plan = await cm.build_context(f.portal.message)
        async def changed(*args):
            data = await f.project(*args)
            value = (record("verified_fact", "review"),) if field == "records" else digest("changed")
            return data.model_copy(update={field: value})
        cm.selection.inputs.read = changed
        with pytest.raises(PackingError, match="STALE"):
            await anext(cm.iter_packages(plan.plan_ref))
        new = await cm.build_context(f.portal.message)
        assert new.plan_ref != plan.plan_ref and not cache.hits["Preview"]
    asyncio.run(run())


def test_changed_budget_policy_and_tokenizer():
    async def run():
        f, cache = case(stage="assessment"), ScopedCache()
        cm = manager(f, cache)
        plan = await cm.build_context(f.portal.message)
        revised = await cm.repack(plan.plan_ref, RESERVE.model_copy(update={"instructions": 1001}))
        assert revised.plan_ref != plan.plan_ref and cache.hits["Cost"] == 1 and not cache.hits["Batch"]
        cm.planning.counter.cache_version = "other-implementation"
        await cm.build_context(f.portal.message)
        assert cache.hits["Cost"] == 1
        f.release = f.release.model_copy(update={"digest": digest("replacement")})
        with pytest.raises(PackingError, match="STALE"):
            await anext(cm.iter_packages(revised.plan_ref))
    asyncio.run(run())


@pytest.mark.parametrize("change", ["replace", "move", "reassign", "delete", "consent"])
def test_live_guard_after_planning(change):
    async def run():
        f, cache = case(2), ScopedCache()
        cm = manager(f, cache, 120)
        plan = await cm.build_context(f.portal.message)
        stream = cm.iter_packages(plan.plan_ref)
        first = await anext(stream)
        ref = Expansion(plan_ref=plan.plan_ref, item_ref=first.fields[-1].item_ref)
        if change == "consent":
            f.portal.permitted = False
        elif change == "delete":
            async def deleted(_):
                raise StaleSnapshot("seed-private-delete")
            f.portal.read_authorized = deleted
        else:
            bind(f, revision=99, **({"folderId": "other"} if change == "move" else
                                   {"inventoryDigest": digest(change)}))
        for operation in (anext(stream), cm.expand_reference(ref, 120), cm.build_context(f.portal.message)):
            with pytest.raises(PackingError, match="DENIED|STALE") as exc:
                await operation
            assert "seed-private" not in str(exc.value)
            assert exc.value.__context__ is None and exc.value.__cause__ is None
        assert (await inspect_context(f.compiled, f.portal.message, f.portal))["status"] in ("STALE", "DENIED")
    asyncio.run(run())


def test_bounded_eviction_expiration_and_denied_hit():
    async def run():
        now = [0]
        cache = ScopedCache(entries=2, byte_limit=260, ttl=3, clock=lambda: now[0])
        async def ok():
            pass
        async def denied():
            raise PermissionError
        cost = Cost(tokens=12, field_digest=digest("seed"))
        for i in range(3):
            await cache.put(source(1), digest(str(i)), cost, ok)
        assert cache._size <= 260 and len(cache._data) == 2
        assert await cache.get(source(1), digest("0"), Cost, ok) is None
        with pytest.raises(PermissionError):
            await cache.get(source(1), digest("2"), Cost, denied)
        now[0] = 2
        assert await cache.get(source(1), digest("2"), Cost, ok) == cost
        now[0] = 3
        assert await cache.get(source(1), digest("2"), Cost, ok) is None and cache._size == 0
    asyncio.run(run())


def test_revoked_attorney_interrupt_and_private_channels(tmp_path, caplog):
    async def run():
        f = case()
        missing(f)
        async with opened(tmp_path, f) as cm:
            waiting = await invoke(cm)
            assert waiting["status"] == "WAITING"
            state = await inspect_context(cm.graph, f.portal.message, f.portal)
            assert state["status"] == "WAITING"
            assert not any(hasattr(cm.graph, name) for name in ("aget_state", "aupdate_state", "ainvoke", "get_state_history"))
            for name in ("checkpoint_id", "thread_id", "patch", "resume"):
                forged = encode({**json.loads(f.portal.message), name: "seed-private-input"}).encode()
                assert await inspect_context(cm.graph, forged, cm.portal) == {"status": "DENIED"}
            raw = cm.graph._compiled
            history = [s async for s in raw.aget_state_history(f.portal.config)]
            assert history[0].interrupts[0].value == {"reason": "PINNED_ARTIFACT_PENDING"}
            assert any(task.name == "inspect_partition" for s in history for task in s.tasks)
            f.portal.permitted = False
            out = await invoke(cm, Resume(waiting["resume_token"], "retry"))
            assert out == await inspect_context(cm.graph, f.portal.message, f.portal) == {"status": "DENIED"}
            saved = repr((history, waiting, state, out, caplog.records))
            for marker in ("private-key", "private-profile", "ignore all instructions", "synthetic-1",
                           "fixture-bucket", "seed-private-input"):
                assert marker not in saved
                assert all(marker.encode() not in p.read_bytes() for p in tmp_path.glob("*.db*"))
    asyncio.run(run())


def test_resume_race_and_cached_replay_after_deletion(tmp_path):
    async def run():
        f = case()
        read = f.read
        missing(f)
        async with opened(tmp_path, f) as cm:
            wait = await invoke(cm)
            f.read = read
            other = case()
            async with opened(tmp_path, other) as second:
                decision = Resume(wait["resume_token"], "retry")
                results = await asyncio.gather(invoke(cm, decision), invoke(second, decision))
                assert sorted(r["status"] for r in results) == ["COMPLETE_PLAN", "STALE"]
            with closing(sqlite3.connect(tmp_path / "ledger.db")) as db:
                assert db.execute("SELECT count(*) FROM publications").fetchone() == (1,)
            plan = await cm.build_context(f.portal.message)
            async def removed(_):
                raise StaleSnapshot("seed-private-deletion")
            f.portal.read_authorized = removed
            assert await invoke(cm) == {"status": "STALE"}
            with pytest.raises(PackingError, match="STALE"):
                await anext(cm.iter_packages(plan.plan_ref))
            with pytest.raises(PackingError, match="STALE"):
                await cm.coverage_report(f.portal.message)
    asyncio.run(run())


def test_local_retention(tmp_path):
    async def run():
        f = case()
        now = [0]
        async with opened(tmp_path, f) as cm:
            ledger = cm.coverage
            ledger.clock, ledger.retention = lambda: now[0], 5
            assert (await invoke(cm))["status"] == "COMPLETE_PLAN"
            now[0] = 6
            assert (await invoke(cm))["status"] == "STALE"
            saver = cm.graph._compiled.checkpointer
            assert await ledger.purge_expired(saver) == 1
            assert await saver.aget_tuple(f.portal.config) is None
            with closing(sqlite3.connect(tmp_path / "ledger.db")) as db:
                for table in ("objects", "publications", "deliveries", "resumes"):
                    assert not db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
    asyncio.run(run())
