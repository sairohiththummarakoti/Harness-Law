"""Offline shared contract and compiled graph tests. No service clients."""
import asyncio
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import ValidationError

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE.parent / "src"))

from context_management.contract import ContextRequest, Message  # noqa: E402
from context_management.graph import build_context_graph, run_context_graph, thread_id  # noqa: E402
from context_management.models import ExternalReference, Item  # noqa: E402

RAW = (HERE / "fixtures/context-v1.json").read_bytes().strip()
INVALID = json.loads((HERE / "fixtures/context-invalid.json").read_bytes())
VALID = ContextRequest.model_validate_json(RAW)
REF = VALID.runRef
MESSAGE = Message(schemaVersion="context.v1", runRef=REF).model_dump_json().encode()
SECRET = "synthetic-secret-never-checkpoint"


@pytest.mark.parametrize("mutation", INVALID)
def test_reject_shared_mutation(mutation):
    root = data = json.loads(RAW)
    *path, field = mutation[0].split(".")
    for name in path:
        data = data[name]
    if len(mutation) == 1:
        del data[field]
    else:
        data[field] = mutation[1]
    with pytest.raises(ValidationError):
        ContextRequest.model_validate_json(json.dumps(root))


def test_immutable_and_unknown_precision():
    assert VALID.model_dump_json().encode() == RAW
    assert VALID.source.derived.locator.page is None
    obj = json.loads(RAW)
    obj["source"]["derived"]["locator"] = None
    assert ContextRequest.model_validate(obj).source.derived.locator is None
    obj["source"]["derived"] = obj["policy"] = obj["selection"]["folderId"] = None
    assert ContextRequest.model_validate(obj).source.derived is None
    item = Item(item_ref=REF, kind="candidate_classification", requirement="optional",
                reference=ExternalReference(snapshot_ref=VALID.snapshotRef, artifact_ref=REF,
                                            digest=VALID.configDigest, locator=None))
    with pytest.raises(ValidationError):
        item.kind = "approved_claim"
    with pytest.raises(ValidationError):
        VALID.selection.revision = 99


class FakePortal:
    def __init__(self, raw=RAW, *, permitted=True, current=None, revoke_at=None):
        self.raw = raw
        self.current = current or raw
        self.permitted = permitted
        self.revoke_at = revoke_at
        self.checks = self.loads = 0
        self.secret = SECRET

    async def authorize(self, run_ref):
        self.checks += 1
        if self.revoke_at == self.checks:
            self.permitted = False
        return sha256(self.raw).hexdigest() if self.permitted else None

    async def read_authorized(self, run_ref):
        self.loads += 1
        if not self.permitted:
            raise PermissionError(SECRET)
        return self.current


def config(portal, ref=REF, denied=False):
    digest = None if denied else sha256(portal.raw).hexdigest()
    return {"configurable": {"thread_id": thread_id(ref, digest)}}


@pytest.mark.parametrize("scenario,status,nodes", [
    ("allowed", "BOUND_ONLY", ["validate_scope", "bind_snapshot"]),
    ("denied", "DENIED", ["validate_scope"]),
    ("stale", "STALE", ["validate_scope", "bind_snapshot"]),
    ("unsupported", "UNSUPPORTED_VERSION", ["validate_scope", "bind_snapshot"]),
    ("mismatched_handle", "STALE", ["validate_scope", "bind_snapshot"]),
    ("invalid", "BLOCKED", ["validate_scope", "bind_snapshot"]),
])
def test_compiled_paths(scenario, status, nodes):
    async def check():
        raw = {
            "unsupported": RAW.replace(b"context.v1", b"context.v2"),
            "mismatched_handle": RAW.replace(REF.encode(), VALID.scopeRef.encode()),
            "invalid": RAW.replace(b'"stage":', b'"verified":true,"stage":'),
        }.get(scenario, RAW)
        denied = scenario == "denied"
        portal = FakePortal(raw, permitted=not denied, current=RAW + b" " if scenario == "stale" else raw)
        saver = InMemorySaver()
        graph = build_context_graph(saver)
        assert await run_context_graph(graph, MESSAGE, portal) == {"status": status}
        if denied or scenario == "stale":
            assert portal.loads == int(not denied)
            assert not saver.storage
            return
        assert portal.loads == 2
        cfg = config(portal, denied=denied)
        history = [s async for s in graph._compiled.aget_state_history(cfg)]
        assert [node for s in reversed(history) for node in s.next] == ["__start__", *nodes]
        snapshot = await graph._compiled.aget_state(cfg)
        assert snapshot.values["status"] == status
        assert snapshot.values["run_ref"] == REF
        if status == "BOUND_ONLY":
            assert snapshot.values["snapshot_ref"] == VALID.snapshotRef
            assert snapshot.values["manifest_ref"] == VALID.selection.manifestRef
        else:
            assert "snapshot_ref" not in snapshot.values
        saved = repr((saver.storage, saver.writes, saver.blobs, history))
        for value in [SECRET, VALID.caseId, VALID.scopeRef, VALID.policy.version,
                      VALID.source.objectId, VALID.source.storageVersion, "FakePortal"]:
            assert value not in saved
    asyncio.run(check())


def test_recheck_on_reentry_and_distinct_threads():
    async def check():
        graph = build_context_graph(InMemorySaver())
        portal = FakePortal()
        assert (await run_context_graph(graph, MESSAGE, portal))["status"] == "BOUND_ONLY"
        portal.permitted = False
        assert await run_context_graph(graph, MESSAGE, portal) == {"status": "DENIED"}
        assert portal.loads == 2
        other = FakePortal(RAW.replace(b'"requestRevision":1', b'"requestRevision":2'))
        assert config(portal) != config(other)
        assert (await run_context_graph(graph, MESSAGE, other))["status"] == "BOUND_ONLY"
        assert (await graph._compiled.aget_state(config(other))).values["status"] == "BOUND_ONLY"
        assert (await graph._compiled.aget_state(config(portal))).values["status"] == "BOUND_ONLY"
    asyncio.run(check())


@pytest.mark.parametrize("at", [2, 3, 4, 5])
def test_revocation_at_node_read_or_delivery(at):
    portal = FakePortal(revoke_at=at)
    graph = build_context_graph(InMemorySaver())
    assert asyncio.run(run_context_graph(graph, MESSAGE, portal)) == {"status": "DENIED"}
    assert portal.loads == 1 + int(at >= 4)


def test_no_untrusted_input_or_exception_in_saver():
    class Failure(FakePortal):
        async def read_authorized(self, run_ref):
            raise ValueError(SECRET)

    async def check():
        saver = InMemorySaver()
        graph = build_context_graph(saver)
        portal = Failure()
        for invalid in [RAW, b"{}", MESSAGE.replace(b"{", b'{"role":"owner",'),
                        MESSAGE.replace(b"{", b'{"runRef":"secret",')]:
            assert await run_context_graph(graph, invalid, portal) == {"status": "BLOCKED"}
        assert not saver.storage
        assert await run_context_graph(graph, MESSAGE, portal) == {"status": "BLOCKED"}
        assert SECRET not in repr((saver.storage, saver.writes, saver.blobs))
    asyncio.run(check())


@pytest.mark.skipif(not shutil.which("node") or not (ROOT / "node_modules/zod").exists(),
                    reason="direct pipe requires portal dependencies, shared fixture always tested")
def test_real_typescript_bytes_to_ainvoke():
    script = """
      import { readFileSync } from 'node:fs';
      import { serializeContextJob } from './lib/context-management/contract.ts';
      const input = JSON.parse(readFileSync(0, 'utf8'));
      const {scopeRef, caseId, revision} = input;
      const {message, snapshot} = await serializeContextJob(input.runRef, async () => ({
        current: {scopeRef, caseId, revision}, snapshot: input,
      }));
      process.stdout.write(message);
      process.stdout.write('\\n');
      process.stdout.write(snapshot);
    """
    result = subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", script],
                            cwd=ROOT, input=RAW, capture_output=True, check=True, timeout=20)
    message, snapshot = result.stdout.split(b"\n", 1)
    assert snapshot == RAW and message == MESSAGE
    graph = build_context_graph(InMemorySaver())
    assert asyncio.run(run_context_graph(graph, message, FakePortal(snapshot))) == {"status": "BOUND_ONLY"}
