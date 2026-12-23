"""Real StateGraph with an immutable local copy of the TS transport."""
import asyncio
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from langgraph.checkpoint.memory import InMemorySaver

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE.parent / "src"))

from context_management.graph import build_context_graph, run_context_graph  # noqa: E402
from context_management.inventory import Binding, LocalClaims, Snapshot, StaleSnapshot  # noqa: E402

FIXTURE = json.loads((HERE / "fixtures/context-v2.json").read_bytes())


class LocalPortal:
    def __init__(self, data, claims=None):
        self.message = data["message"].encode()
        self.raw = data["header"].encode()
        self.header = Snapshot.model_validate_json(self.raw)
        self.pages = [p.encode() for p in data["pages"]]
        self.binding = Binding.model_validate(data["binding"])
        self.claims = claims or LocalClaims()
        self.permitted = True
        self.reads = []
        self.hook = None

    async def authorize(self, ref):
        return self.binding.digest if self.permitted and ref == self.header.runRef else None

    async def resolve_run(self, ref):
        if not await self.authorize(ref):
            raise PermissionError("private-detail")
        return self.binding

    async def read_authorized(self, ref):
        await self.resolve_run(ref)
        return self.raw

    async def read_page(self, ref, manifest_ref, offset):
        await self.resolve_run(ref)
        if manifest_ref != self.header.manifestRef:
            raise PermissionError("private-detail")
        self.reads.append(offset)
        if self.hook:
            await self.hook()
        return self.pages[offset // 25]

    @property
    def config(self):
        return {"configurable": {"thread_id": self.binding.thread}}


def test_real_inventory_checkpoint_and_input_isolation():
    async def run():
        portal = LocalPortal(FIXTURE)
        saver = InMemorySaver()
        graph = build_context_graph(saver)
        assert set(graph.get_input_jsonschema()["properties"]) == {"run_ref"}
        for key in ("thread_id", "scopeRef", "manifest_ref", "status", "inventory_digest", "plan_ref"):
            supplied = {**json.loads(portal.message), key: "private-detail"}
            assert await run_context_graph(graph, json.dumps(supplied).encode(), portal) == {"status": "BLOCKED"}
        assert not saver.storage
        assert await run_context_graph(graph, portal.message, portal) == {"status": "PENDING_INPUT"}
        history = [s async for s in graph._compiled.aget_state_history(portal.config)]
        assert [n for s in reversed(history) for n in s.next] == [
            "__start__", "validate_scope", "bind_snapshot", "inventory", "dispatch",
            "inspect_partition", "inspect_partition", "reconcile_wave"]
        values = history[0].values
        assert values["inventory_digest"] == portal.header.inventoryDigest
        assert values["source_count"] == 2 and values["available_count"] == values["pending_count"] == 1
        assert portal.binding.thread not in (portal.header.runRef, portal.binding.internal_ref)
        saved = repr((saver.storage, saver.writes, saver.blobs, history))
        for secret in ["private-detail", portal.header.caseId, portal.header.scopeRef, "LocalPortal",
                       json.loads(portal.pages[0])["items"][0]["sourceRef"]]:
            assert secret not in saved
        portal.permitted = False
        assert await run_context_graph(graph, portal.message, portal) == {"status": "DENIED"}
        assert portal.reads == [0]
    asyncio.run(run())


def test_atomic_claim_conflict_release_and_replay():
    async def run():
        portal = LocalPortal(FIXTURE)
        graph = build_context_graph(InMemorySaver())
        entered, finish = asyncio.Event(), asyncio.Event()

        async def pause():
            entered.set()
            await finish.wait()

        portal.hook = pause
        first = asyncio.create_task(run_context_graph(graph, portal.message, portal))
        await asyncio.wait_for(entered.wait(), 5)
        assert await run_context_graph(graph, portal.message, portal) == {"status": "IN_PROGRESS"}
        other = LocalPortal({**FIXTURE, "binding": {**FIXTURE["binding"], "digest": "0" * 64}}, portal.claims)
        assert await run_context_graph(graph, other.message, other) == {"status": "CONFLICT"}
        finish.set()
        assert await first == {"status": "PENDING_INPUT"}
        assert await run_context_graph(graph, other.message, other) == {"status": "CONFLICT"}
        assert await run_context_graph(graph, portal.message, portal) == {"status": "PENDING_INPUT"}
        assert portal.reads == [0, 0]
    asyncio.run(run())


@pytest.mark.parametrize("fault,status", [
    ("revoke", "DENIED"), ("stale", "STALE"), ("modify", "STALE"), ("scope", "DENIED"),
    ("short", "STALE"), ("reverse", "STALE"), ("bad", "BLOCKED"),
])
def test_read_faults(fault, status):
    async def run():
        portal = LocalPortal(FIXTURE)
        graph = build_context_graph(InMemorySaver())
        page = json.loads(portal.pages[0])
        if fault == "scope":
            portal.binding = portal.binding.model_copy(update={"scope_ref": "ref_" + "9" * 32})
        if fault == "short":
            page["items"].pop()
        if fault == "reverse":
            page["items"].reverse()
        if fault == "modify":
            page["items"][0]["versionDigest"] = "1" * 64
        if fault == "bad":
            page["items"][0]["body"] = "private-detail"
        portal.pages[0] = json.dumps(page, separators=(",", ":")).encode()

        async def change():
            if fault == "revoke":
                portal.permitted = False
            if fault == "stale":
                raise StaleSnapshot("private-detail")

        portal.hook = change
        assert await run_context_graph(graph, portal.message, portal) == {"status": status}
        if fault == "scope":
            assert not portal.reads
    asyncio.run(run())


def test_empty_requires_authority():
    data = json.loads(FIXTURE["header"])
    data.update(count=0, inventoryDigest=sha256(b"[]").hexdigest())
    raw = json.dumps(data, separators=(",", ":"))
    binding = {**FIXTURE["binding"], "digest": sha256(raw.encode()).hexdigest()}
    portal = LocalPortal({**FIXTURE, "header": raw, "binding": binding, "pages": []})
    graph = build_context_graph(InMemorySaver())
    assert asyncio.run(run_context_graph(graph, portal.message, portal)) == {"status": "EMPTY_SCOPE"}
    portal.permitted = False
    assert asyncio.run(run_context_graph(graph, portal.message, portal)) == {"status": "DENIED"}


@pytest.mark.skipif(not shutil.which("node") or not (ROOT / "node_modules/zod").exists(),
                    reason="direct pipe requires portal dependencies")
def test_live_typescript_pages_and_distinct_criteria():
    script = """
      import {transport} from './tests/fixtures/context-portal.ts';
      console.log(JSON.stringify([await transport(51), await transport(51,false,'C05'),
           await transport(51,false,'C04','v2'), await transport(0), await transport(26,true)]));
    """
    output = subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", script],
                            cwd=ROOT, check=True, capture_output=True, timeout=45)
    data = json.loads(output.stdout)

    async def run():
        graph = build_context_graph(InMemorySaver())
        claims = LocalClaims()
        # The first two jobs share a run service. Independent scenarios reuse synthetic identifiers.
        portals = [LocalPortal(d, claims if i < 2 else None) for i, d in enumerate(data)]
        # The synthetic TS receipts have no protected object reader or conversion lineage.
        for p, status in zip(portals, ["INCOMPLETE"] * 3 + ["EMPTY_SCOPE", "PENDING_INPUT"]):
            assert await run_context_graph(graph, p.message, p) == {"status": status}
            assert p.reads == list(range(0, p.header.count, 25))
            values = (await graph._compiled.aget_state(p.config)).values
            assert values["inventory_digest"] == p.header.inventoryDigest
            assert values["source_count"] == p.header.count
            if p.header.count:
                assert "UNVERIFIABLE" in values["issues"]
                assert values["surveyed"] == p.header.count
        a, b, replacement, _, pending = portals
        assert a.header.criterion != b.header.criterion
        assert a.binding.thread != b.binding.thread
        assert a.header.revision == replacement.header.revision
        assert a.header.inventoryDigest != replacement.header.inventoryDigest
        assert a.binding.key == replacement.binding.key
        replacement.claims = claims
        assert await run_context_graph(graph, replacement.message, replacement) == {"status": "CONFLICT"}
        assert (await graph._compiled.aget_state(pending.config)).values["available_count"] == 25
    asyncio.run(run())
