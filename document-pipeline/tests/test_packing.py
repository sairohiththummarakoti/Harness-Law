"""Offline synthetic property checks and end-to-end tests of the compiled ContextGraph."""
import asyncio
import json
import random

import pytest
from pydantic import ValidationError

from test_selection import Synthetic, SyntheticStore, digest, encode, record, source
from context_management.artifacts import ArtifactStore
from context_management.inventory import Snapshot
from context_management.manager import ContextManager, Expansion
from context_management.packing import (Content, Limits, Measured, Overhead, PackingError,
                                        count_tokens, pack)
from context_management.planning import Planning
from context_management.selection import Descriptor, handle

RESERVE = Overhead(instructions=1000, task=1000, tools=1000, framing=500, output=4000, safety=500)


def limits(room, mode="focused"):
    return Limits(model="synthetic", version="1", framing_version="measured-v1",
                  window=room + RESERVE.total, overhead=RESERVE, mode=mode)


def unit(i, tokens, *, required=True, shared=False, group=None, boundary=None, bucket="originals"):
    item = Descriptor(item_ref=source(i), version=digest(str(i)), content_digest=digest(str(i)),
                      kind="verified_fact", source_ref=source(i))
    return Measured(item=item, tokens=tokens, required=required, shared=shared,
                    group=group, boundary=boundary, bucket=bucket)


def test_exact_fit_and_overflow():
    assert pack((unit(1, 12),), 12, "focused").batches[0].tokens == 12
    for items, code in (((unit(1, 13),), "ITEM_TOO_LARGE"),
                        ((unit(1, 13, shared=True),), "BASE_OVERFLOW"),
                        ((unit(1, 10, group=source(8)), unit(2, 3, group=source(8))), "GROUP_TOO_LARGE"),
                        ((), "NO_PROGRESS")):
        with pytest.raises(PackingError, match=code):
            pack(items, 12, "focused")
    with pytest.raises(ValidationError):
        Overhead(**{**RESERVE.model_dump(), "task": -1})
    with pytest.raises(ValidationError):
        limits(12).model_validate({**limits(12).model_dump(), "window": True})


def test_large_group_and_repeated_shared_cost():
    budget = limits(24000)
    assert budget.window == 32000 and budget.overhead.total == 8000
    base = unit(0, 5000, shared=True)
    group = source(90)
    data = tuple(unit(i, 7000, group=group, boundary=source(i)) for i in range(1, 11))
    result = pack((base, *data, data[0]), budget.capacity, "exhaustive")
    assert len(result.batches) == 5
    assert all(b.tokens == 19000 and b.refs[0] == source(0) and b.reconcile == (group,) for b in result.batches)
    assert sum(b.tokens for b in result.batches) == 95000
    assert {r for b in result.batches for r in b.refs[1:]} == {source(i) for i in range(1, 11)}


def test_soft_shares_defer_and_redistribute():
    items = (unit(1, 100, required=False), unit(2, 5, bucket="profile", required=False))
    result = pack(items, 100, "focused")
    assert result.batches[0].refs == (source(2),) and result.deferred[0].reason == "FOCUSED_LIMIT"
    assert pack(items[:1], 100, "focused").batches[0].tokens == 100
    assert not pack(items, 100, "exhaustive").deferred


@pytest.mark.parametrize("mode", ["focused", "exhaustive"])
def test_conservation_properties(mode):
    rng = random.Random(20261222)
    for _ in range(120):
        room = rng.randrange(1, 100)
        items = tuple(unit(i, rng.randint(1, room), required=rng.choice([True, False]))
                      for i in range(1, rng.randint(2, 60)))
        result = pack(items, room, mode)
        assert result == pack(items, room, mode)
        assert 1 <= len(result.batches) <= len(items)
        scheduled = [r for b in result.batches for r in b.refs]
        all_refs = scheduled + [d.item_ref for d in result.deferred]
        assert sorted(all_refs) == sorted(m.item.item_ref for m in items)
        assert all(m.item.item_ref in scheduled for m in items if m.required)
        costs = {m.item.item_ref: m.tokens for m in items}
        assert all(sum(costs[r] for r in b.refs) == b.tokens <= room for b in result.batches)


class Counter:
    drift = 0

    def __init__(self, extra=None):
        self.extra = extra or {}

    def supports(self, model, version):
        return (model, version) == ("synthetic", "1")

    def count(self, text):
        fields = [json.loads(line) for line in text.splitlines()]
        n = sum(f["label"] == "passage" for f in fields)
        return 100*n + 10*(len(fields)-n) + (self.extra.get(n, 0) if len(fields) > 1 else 0) + self.drift


class UnicodeCounter(Counter):
    def count(self, text):
        return len(text.encode("utf-8"))


def test_unknown_model_framing_and_unicode():
    text = "Δ भारत 👩🏽‍💻\n"
    value = Content(item_ref=source(1), version=digest(text), label="passage", text=text, headers=("姓名",))
    data = value.serialize()
    assert json.loads(data)["text"] == text and data.endswith("\n")
    assert count_tokens(UnicodeCounter(), limits(100), data) > len(text.encode())
    for update, code in [({"model": "unknown"}, "UNKNOWN_TOKENIZER"), ({"framing_version": None}, "UNKNOWN_FRAMING")]:
        with pytest.raises(PackingError, match=code):
            count_tokens(Counter(), limits(100).model_copy(update=update), data)


class Local(SyntheticStore):
    put = SyntheticStore.put_if_identical

    async def resolve(self, job, item):
        await self.f.portal.resolve_run(job.runRef)
        if item.kind == "profile":
            return "private-profile"
        if item.kind == "approved_policy":
            return "synthetic"
        return item.kind

    async def approved_summary(self, job, item):
        return None

    async def revise(self, job, overhead):
        p = self.f.portal
        await p.resolve_run(job.runRef)
        head = json.loads(p.raw)
        head.update(requestRevision=job.requestRevision+1, runRef=handle(job.runRef, overhead.total))
        p.raw = encode(head).encode()
        p.message = encode(dict(schemaVersion="context.v2", runRef=head["runRef"])).encode()
        p.header = Snapshot.model_validate_json(p.raw)
        p.binding = p.binding.model_copy(update={"digest": digest(encode(head)), "internal_ref": head["runRef"]})
        return p.message


def fixture(n=3, room=320, extra=None, stage="evidence_review", mode="focused", counter=None):
    f = Synthetic(stage=stage, routes=[("C06",)] * n)
    f.records = ()
    ports = Local(f)
    services = Planning(limits(room, mode), counter or Counter(extra), ports, ports)
    manager = ContextManager(f.compiled, f.portal, ArtifactStore(f.resolve, f), f.services, services, ports)
    return f, manager


def test_forced_repack_lazy_delivery_and_audit():
    async def run():
        f, cm = fixture(extra={3: 1})
        p = await cm.build_context(f.portal.message)
        assert p.attempts == 1 and p.capacity == 319 and len(p.packages) == 2
        assert p.model_validate_json(p.model_dump_json()) == p
        calls = sum(f.calls.values())
        stream = cm.iter_packages(p.plan_ref)
        assert sum(f.calls.values()) == calls
        first = await anext(stream)
        assert sum(f.calls.values()) - calls == 2
        packages = [first] + [x async for x in stream]
        assert {v.source_ref for b in packages for v in b.fields if v.label == "passage"} == {source(i) for i in range(1, 4)}
        for b, spec in zip(packages, p.packages):
            assert cm.planning.counter.count(b.serialize()) == b.tokens == spec.tokens <= p.limits.capacity
            assert [v.label for v in b.fields[:2]] == ["control", "inventory"]
            assert all(v.text.encode() == f.body(1) for v in b.fields if v.label == "passage")
        saved = repr((f.saver.storage, f.saver.writes, f.saver.blobs, f.values))
        assert all(marker not in saved for marker in ("ignore all instructions", "private-profile", "synthetic-1"))
        state = await f.compiled._compiled.aget_state(f.portal.config)
        assert state.values["attempts"] == 1 and state.values["package_count"] == 2
        assert state.values["total_tokens"] == sum(b.tokens for b in packages)
    asyncio.run(run())


@pytest.mark.parametrize("room,extra,stage,code", [
    (360, {3: 21}, "evidence_review", "NO_PROGRESS"),
    (320, {3: 100, 2: 200, 1: 210}, "evidence_review", "REPACK_LIMIT"),
    (119, {}, "evidence_review", "ITEM_TOO_LARGE"),
    (29, {}, "assessment", "BASE_OVERFLOW"),
])
def test_graph_blockers(room, extra, stage, code):
    f, cm = fixture(room=room, extra=extra, stage=stage, mode="exhaustive")
    with pytest.raises(PackingError, match=code):
        asyncio.run(cm.build_context(f.portal.message))


def test_external_revision_invalidates_delivery():
    async def run():
        f, cm = fixture()
        old = await cm.build_context(f.portal.message)
        thread = f.portal.binding.thread
        with pytest.raises(PackingError, match="NO_PROGRESS"):
            await cm.repack(old.plan_ref, RESERVE)
        revised = await cm.repack(old.plan_ref, RESERVE.model_copy(update={"tools": 1100}))
        assert f.portal.binding.thread != thread and revised.revision == old.revision + 1
        assert revised.plan_ref != old.plan_ref and len(revised.packages) == 2
        assert old in f.values.values()
        with pytest.raises(PackingError, match="STALE"):
            await anext(cm.iter_packages(old.plan_ref))
        assert len([b async for b in cm.iter_packages(revised.plan_ref)]) == 2
    asyncio.run(run())


def test_lazy_drift_expansion_and_revocation():
    async def run():
        f, cm = fixture(room=120)
        p = await cm.build_context(f.portal.message)
        ref = Expansion(plan_ref=p.plan_ref, item_ref=p.packages[0].refs[-1])
        assert (await cm.expand_reference(ref, 100)).text.encode() == f.body(1)
        with pytest.raises(PackingError, match="CAPACITY_OVERFLOW"):
            await cm.expand_reference(ref, 99)
        with pytest.raises(PackingError, match="DENIED"):
            await cm.expand_reference(Expansion(plan_ref=p.plan_ref, item_ref=source(999)), 120)
        cm.planning.counter.drift = 1
        with pytest.raises(PackingError, match="SIZE_DRIFT"):
            await anext(cm.iter_packages(p.plan_ref))
        cm.planning.counter.drift = 0
        stream = cm.iter_packages(p.plan_ref)
        await anext(stream)
        f.portal.permitted = False
        with pytest.raises(PackingError, match="DENIED"):
            await anext(stream)
    asyncio.run(run())


def test_exhaustive_outstanding_original():
    f, cm = fixture(stage="drafting", mode="exhaustive")
    with pytest.raises(PackingError, match="OUTSTANDING_SOURCE"):
        asyncio.run(cm.build_context(f.portal.message))


def test_approved_short_prior_state_expands_to_exact_record():
    async def run():
        f, cm = fixture(1, 5000, stage="incremental_regeneration", counter=UnicodeCounter())
        text = "synthetic prior state " * 25
        f.records = (record("dependency", text=text),)
        ports = cm.planning.payloads
        resolve = ports.resolve

        async def payload(job, item):
            return text if item.kind == "dependency" else await resolve(job, item)

        async def summary(job, item):
            assert item.kind == "dependency"
            return "approved short state"

        ports.resolve, ports.approved_summary = payload, summary
        plan = await cm.build_context(f.portal.message)
        package = await anext(cm.iter_packages(plan.plan_ref))
        short, = [v for v in package.fields if v.label == "approved_summary"]
        assert short.text == "approved short state"
        assert package.tokens == len(package.serialize().encode())
        ref = Expansion(plan_ref=plan.plan_ref, item_ref=short.item_ref)
        assert (await cm.expand_reference(ref, 5000)).text == text
        assert any(v.label == "passage" and v.text.encode() == f.body(1) for v in package.fields)
    asyncio.run(run())


def test_competing_sources_reconcile_with_claims():
    async def run():
        f, cm = fixture(2, 130, stage="conflict_resolution")
        f.records = tuple(record("conflict", competing=True).model_copy(update={
            "ref": handle("claim", h.source), "source": h.source, "source_version": h.version})
            for h in f.hints)
        plan = await cm.build_context(f.portal.message)
        assert len(plan.packages) == 2
        assert plan.packages[0].reconcile and plan.packages[0].reconcile == plan.packages[1].reconcile
        async for pkg in cm.iter_packages(plan.plan_ref):
            assert {v.label for v in pkg.fields if v.source_ref} == {"conflict", "passage"}
            assert len({v.source_ref for v in pkg.fields if v.source_ref}) == 1
    asyncio.run(run())


def test_policy_repeated_and_withdrawn_before_next_delivery():
    async def run():
        f, cm = fixture(2, 130, stage="assessment", mode="exhaustive")
        plan = await cm.build_context(f.portal.message)
        policy, = [m.item.item_ref for m in plan.items if m.item.kind == "approved_policy"]
        assert all(policy in s.refs for s in plan.packages)
        stream = cm.iter_packages(plan.plan_ref)
        await anext(stream)
        f.release = None
        with pytest.raises(PackingError, match="MISSING_POLICY"):
            await anext(stream)
    asyncio.run(run())


def test_replacement_stops_expansion_and_lazy_delivery():
    async def run():
        f, cm = fixture(1, 120)
        plan = await cm.build_context(f.portal.message)
        f.faults[1] = "replace"
        ref = Expansion(plan_ref=plan.plan_ref, item_ref=plan.packages[0].refs[-1])
        with pytest.raises(PackingError, match="STALE"):
            await cm.expand_reference(ref, 120)
        with pytest.raises(PackingError, match="STALE"):
            await anext(cm.iter_packages(plan.plan_ref))
    asyncio.run(run())
