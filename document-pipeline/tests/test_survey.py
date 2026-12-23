"""Real Send/barrier tests with a simulated private conversion ledger."""
import asyncio
from hashlib import sha256
import json
from itertools import permutations

from langgraph.checkpoint.memory import InMemorySaver
import pytest

from test_artifacts import ArtifactStore, simulated, SCOPE, SNAPSHOT
from test_inventory import FIXTURE, LocalPortal
from context_management import graph
from context_management.survey import Result, merge_results, partition


def encode(value):
    return json.dumps(value, separators=(",", ":"))


class SurveyFixture:
    def __init__(self, count, reverse=False):
        self.reverse = reverse
        self.peak = self.active = self.checks = 0
        self.finished = []
        self.calls = {}
        self.faults = {}
        self.pins = {}
        items = []
        for i in range(1, count + 1):
            pin, item = simulated(i, {"document.txt": self.body(i)})
            self.pins[item.sourceRef] = pin
            items.append(item.model_dump())
        header = json.loads(FIXTURE["header"])
        header.update(scopeRef=SCOPE, snapshotRef=SNAPSHOT, count=count,
                      inventoryDigest=sha256(encode(items).encode()).hexdigest())
        binding = {**FIXTURE["binding"], "scope_ref": SCOPE, "digest": sha256(encode(header).encode()).hexdigest()}
        pages = [encode(dict(manifestRef=header["manifestRef"], offset=i, items=items[i:i+25]))
                 for i in range(0, count, 25)]
        self.portal = LocalPortal({**FIXTURE, "binding": binding, "header": encode(header), "pages": pages})
        self.saver = InMemorySaver()
        self.compiled = graph.build_context_graph(self.saver)

    @staticmethod
    def body(i):
        return f"private-body-{i}".encode()

    async def resolve(self, scope, snapshot, ref):
        self.checks += 1
        assert scope == SCOPE and snapshot == SNAPSHOT
        return self.pins[ref]

    async def read(self, bucket, key, pin):
        i = int(key.split("upload-")[1].split("/")[0], 16)
        self.calls[i] = self.calls.get(i, 0) + 1
        self.active += 1
        self.peak = max(self.peak, self.active)
        try:
            await asyncio.sleep(.003 * ((4 - i % 4) if self.reverse else i % 4))
            self.finished.append(i)
            fault = self.faults.get(i)
            if fault == "transient" and self.calls[i] == 1:
                raise TimeoutError("secret failure")
            if fault == "permanent":
                raise RuntimeError("secret failure")
            if fault == "revoke":
                self.portal.permitted = False
            if fault == "replace":
                return b"changed"
            return self.body(i)
        finally:
            self.active -= 1

    async def run(self, **kwargs):
        out = await graph.run_context_graph(self.compiled, self.portal.message, self.portal,
                                            store=ArtifactStore(self.resolve, self), **kwargs)
        state = await self.compiled._compiled.aget_state(self.portal.config)
        return out["status"], state.values


def test_reducer_laws_and_partition_stability():
    maps = [{str(i): Result(digest=str(i) * 64, count=1, units=1, issues=[])} for i in range(3)]
    for a, b, c in permutations(maps):
        assert merge_results(a, a) == a
        assert merge_results(a, b) == merge_results(b, a)
        assert merge_results(merge_results(a, b), c) == merge_results(a, merge_results(b, c))
    conflict = {"0": maps[1]["1"]}
    assert merge_results(maps[0], conflict)["0"]["issues"] == ["INVARIANT_FAILURE"]
    inputs = [(f"{i:03}", 100) for i in range(16)]
    inputs[1] = ("001", 500000)
    assert partition(inputs) == partition(inputs[::-1])
    assert ("001",) in partition(inputs)
    assert max(map(len, partition(inputs))) <= 4


def test_order_concurrency_transient_and_checkpoint_replay():
    async def run():
        a, b = SurveyFixture(7), SurveyFixture(7, reverse=True)
        b.faults[2] = "transient"
        status, x = await a.run(max_concurrency=3)
        other, y = await b.run(max_concurrency=3)
        assert status == other == "INSPECTED"
        assert a.peak == b.peak == 3 and a.finished != b.finished
        assert b.calls[2] == 2 and b.checks > a.checks
        assert x["survey_digest"] == y["survey_digest"]
        assert x["surveyed"] == 7 and x["wave"] == 1
        assert merge_results(x["results_by_id"], y["results_by_id"]) == x["results_by_id"]
        saved = repr((b.saver.storage, b.saver.writes, b.saver.blobs))
        assert all(secret not in saved for secret in ["private-body", "secret failure", "fixture.pdf",
                                                       "fixture-bucket", "original-v1", "SurveyFixture"])
        again, z = await a.run(max_concurrency=2)
        assert again == "INSPECTED" and z["survey_digest"] == x["survey_digest"]
    asyncio.run(run())


@pytest.mark.parametrize("fault,expected", [
    ("permanent", "INCOMPLETE"), ("replace", "STALE"), ("revoke", "DENIED"),
])
def test_read_failures(fault, expected):
    f = SurveyFixture(7)
    f.faults[1] = fault
    status, state = asyncio.run(f.run())
    assert status == expected and f.calls[1] == 1
    assert "secret failure" not in repr((state, f.saver.writes))
    if fault == "permanent":
        assert tuple(state["issues"]) == ("FAILED",) and state["surveyed"] == 7
    else:
        assert len(f.calls) <= 4


def test_exhaustion_and_hard_concurrency_bound():
    f = SurveyFixture(7)
    status, state = asyncio.run(f.run(max_waves=1, max_concurrency=2))
    assert status == "INCOMPLETE" and "WAVE_LIMIT" in state["issues"]
    assert len(f.calls) == 4 and f.peak == 2


def test_full_inventory_at_maximum_wave_count():
    # Without lineage each source has unknown work and is isolated in its own partition.
    async def run():
        f = SurveyFixture(200)
        out = await graph.run_context_graph(f.compiled, f.portal.message, f.portal)
        assert out == {"status": "INCOMPLETE"}
        state = (await f.compiled._compiled.aget_state(f.portal.config)).values
        assert state["surveyed"] == len(state["results_by_id"]) == 200
        assert state["wave"] == 49 and tuple(state["issues"]) == ("UNVERIFIABLE",)
        assert f.portal.reads == list(range(0, 200, 25))
    asyncio.run(run())


@pytest.mark.parametrize("fault", ["drop", "conflict"])
def test_bad_worker_result_never_advances(monkeypatch, fault):
    real = graph.inspect_partition

    async def broken(work, runtime):
        update = await real(work, runtime)
        if fault == "drop":
            return {}
        values = update["results_by_id"]
        key = next(iter(values))
        return {"results_by_id": merge_results(values, {key: {**values[key], "count": 99}})}

    monkeypatch.setattr(graph, "inspect_partition", broken)
    f = SurveyFixture(7)
    status, state = asyncio.run(f.run())
    assert status == ("INCOMPLETE" if fault == "drop" else "INVARIANT_FAILURE")
    assert state["cursor"] == 0 and len(f.calls) == 4
