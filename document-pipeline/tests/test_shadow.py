"""Opt-in cross-runtime gate. Node owns authorization and every byte of the queue payload."""
import asyncio
import base64
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "document-pipeline" / "src"))
os.environ.setdefault("AWS_EC2_METADATA_DISABLED", "true")
from test_worker import env, worker  # noqa: E402,F401
import evidence_paths
from context_management.artifacts import ArtifactStore, FixtureReader, OutputPin, Receipt, SourcePin
from context_management.candidates import Projection, SelectionServices
from context_management.durable import LocalLedger, durable_saver
from context_management.graph import build_context_graph
from context_management.inventory import Binding, InventoryMessage, LocalClaims, Snapshot, StaleSnapshot
from context_management.manager import ContextManager
from context_management.packing import Limits, Overhead
from context_management.planning import Planning
from context_management.selection import Config, fingerprint
from context_management.shadow import run_shadow


class Pipe:
    def __init__(self, process):
        self.process = process
        self.lock = asyncio.Lock()
        self.claims = LocalClaims()
        self.hook = None
        self.checked = 0

    async def call(self, op, **values):
        async with self.lock:
            self.process.stdin.write(json.dumps(dict(op=op, **values)).encode() + b"\n")
            await self.process.stdin.drain()
            reply = json.loads(await asyncio.wait_for(self.process.stdout.readline(), 10))
        if reply.get("code") == "STALE":
            raise StaleSnapshot
        if reply.get("code") == "DENIED":
            raise PermissionError
        if "value" not in reply:
            raise RuntimeError("transport_error")
        return reply["value"]

    async def authorize(self, ref):
        return (await self.resolve_run(ref)).digest

    async def resolve_run(self, ref):
        return Binding.model_validate(await self.call("binding", ref=ref))

    async def read_authorized(self, ref):
        return base64.b64decode(await self.call("header", ref=ref), validate=True)

    async def read_page(self, ref, manifest_ref, offset):
        return base64.b64decode(await self.call("page", ref=ref, manifest=manifest_ref, offset=offset), validate=True)

    async def cancelled(self, job):
        self.checked += 1
        if self.hook and self.checked == 2:
            await self.call(self.hook)
        return await self.call("cancelled", ref=job.runRef, correlation=job.correlationId)

    async def read(self, job, profile, rule):
        # The portal supplies routing. No invented facts, policy or claims.
        return Projection(request_digest=await self.authorize(job.runRef))

    async def resolve(self, *args):
        raise AssertionError("unexpected_payload")


class ByteCounter:
    def supports(self, model, version):
        return (model, version) == ("synthetic", "1")

    def count(self, text):
        return len(text.encode())


def produce(fake, catalog, root):
    receipts, paths = {}, {}
    for i, obj in enumerate(catalog):
        key = obj["key"]
        assert obj["hash"] == sha256(b"%PDF-1.4 fake").hexdigest()
        assert worker.process("offline", key) == "indexed"
        derived = evidence_paths.derived_key(evidence_paths.parse_upload_key(key), "chunks.jsonl")
        body = fake.puts[derived]
        path = root / f"derived-{i}.jsonl"
        path.write_bytes(body)
        paths["offline", derived, "derived-1"] = path
        output = OutputPin(name="chunks.jsonl", version="derived-1", size=len(body), digest=sha256(body).hexdigest())
        receipts[obj["id"]] = Receipt(bucket="offline", key=key, original_version=obj["version"],
                                     original_hash=obj["hash"], outputs=(output,), page_count=1, variant="native")
    return receipts, FixtureReader(paths)


async def dispatch(portal, receipts, revision):
    packet = await portal.call("dispatch", receipts={k: r.digest for k,r in receipts.items()},
                               revision=revision, config=fingerprint(Config()))
    message = base64.b64decode(packet["wire"], validate=True)
    ref = InventoryMessage.model_validate_json(message).runRef
    job = Snapshot.model_validate_json(await portal.read_authorized(ref))
    assert job.criterion == "C04" and job.requestRevision == revision and job.count == 2
    pins = {}
    for row in packet["pins"]:
        item, oid = row["item"], row["objectId"]
        assert item["classification"] == "confirmed_association"
        receipt = receipts[oid]
        pins[item["sourceRef"]] = SourcePin(scope_ref=job.scopeRef, snapshot_ref=job.snapshotRef,
            source_ref=item["sourceRef"], version_digest=item["versionDigest"], artifact_ref=item["artifactRef"],
            owner=evidence_paths.parse_upload_key(receipt.key)["user_id"], bucket=receipt.bucket, key=receipt.key,
            object_id=oid, version=receipt.original_version, content_hash=receipt.original_hash, receipt=receipt)

    async def resolve(scope, snapshot, source):
        if scope != job.scopeRef or snapshot != job.snapshotRef or await portal.read_authorized(ref) != raw:
            raise StaleSnapshot
        return pins[source]

    raw = await portal.read_authorized(ref)
    return message, resolve


@pytest.mark.parametrize("scenario", ["valid", "replace", "deny", "cancel", "failed"])
def test_shadow_transport(tmp_path, monkeypatch, env, scenario):
    # Redirect the existing worker's Lambda scratch path into this test's private directory.
    fake, _ = env
    monkeypatch.setattr(worker, "os", SimpleNamespace(path=SimpleNamespace(
        join=lambda _, name: str(tmp_path / name), exists=os.path.exists), remove=os.remove, environ=os.environ))
    monkeypatch.setattr(worker.chunker, "chunk_document", lambda doc: [
        dict(text="synthetic completion record", pages=[1], headings=[], token_count=4, overlap_tokens=0)])

    async def run():
        node = await asyncio.create_subprocess_exec("node", "--experimental-strip-types",
            "tests/fixtures/shadow-portal.ts", cwd=ROOT, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
        try:
            portal = Pipe(node)
            receipts, reader = produce(fake, await portal.call("catalog"), tmp_path)
            message, resolve = await dispatch(portal, receipts, 1)
            ledger = LocalLedger(tmp_path / "ledger.db", portal)
            budget = Limits(model="synthetic", version="1", window=8192, mode="exhaustive",
                            framing_version="measured-v1", overhead=Overhead(
                                instructions=100, task=100, tools=0, framing=50, output=500, safety=100))
            async with durable_saver(tmp_path / "graph.db") as saver:
                graph = build_context_graph(saver)
                def manager(resolver):
                    return ContextManager(graph, portal, ArtifactStore(resolver, reader),
                        SelectionServices(portal, portal, ledger), Planning(budget, ByteCounter(), portal, ledger),
                        portal, coverage=ledger)
                cm = manager(resolve)
                assert (await run_shadow(cm, message, portal)).status == "DISABLED" and not portal.checked
                if scenario in ("replace", "cancel"):
                    portal.hook = scenario
                if scenario == "deny":
                    await portal.call("deny")
                if scenario == "failed":
                    async def broken(*args):
                        raise OSError("private-adapter-failure")
                    monkeypatch.setattr(reader, "read", broken)
                if scenario == "valid":
                    race = await asyncio.gather(*(run_shadow(cm, message, portal, local=True) for _ in range(2)))
                    assert sorted(r.status for r in race) == ["COMPLETE_PLAN", "IN_PROGRESS"]
                    out = next(r for r in race if r.status == "COMPLETE_PLAN")
                else:
                    out = await run_shadow(cm, message, portal, local=True)
                expected = dict(valid="COMPLETE_PLAN", replace="STALE", deny="DENIED",
                                cancel="CANCELLED", failed="PARTIAL_PLAN")
                assert out.status == expected[scenario], out
                assert out.processed == 0
                for marker in ("synthetic completion", "private-", "upload-", "owner-demo", "case-demo"):
                    assert marker not in out.model_dump_json()
                if scenario == "valid":
                    assert out.plan_ref and out.batches == 1 and out.located == out.passages == out.sources == 2
                    assert out.trace.count("inspect_partition") == 2
                    assert out.trace.index("inspect_partition") < out.trace.index("reconcile_wave") < out.trace.index("select")
                    assert out.trace[-4:] == ("pack", "verify_plan", "verify_coverage", "publish_plan")
                    assert await run_shadow(cm, message, portal, local=True) == out
                    newer, resolver = await dispatch(portal, receipts, 2)
                    revised = await run_shadow(manager(resolver), newer, portal, local=True)
                    assert revised.status == "COMPLETE_PLAN" and revised.plan_ref != out.plan_ref
                    assert (await run_shadow(cm, message, portal, local=True)).status == "DENIED"
                else:
                    assert not out.batches and not out.plan_ref
                    if scenario == "failed":
                        assert "FAILED" in out.blockers
                    if scenario == "replace":
                        assert (await run_shadow(cm, message, portal, local=True)).status == "STALE"
                with closing(sqlite3.connect(tmp_path / "ledger.db")) as db:
                    publications = db.execute("SELECT count(*) FROM publications").fetchone()[0]
                    assert publications == (2 if scenario == "valid" else 0 if scenario == "deny" else 1)
                    assert db.execute("SELECT count(*) FROM deliveries WHERE result IS NOT NULL").fetchone()[0] == 0
                    assert db.execute("SELECT count(*) FROM deliveries").fetchone()[0] == (2 if scenario=="valid" else 0)
                print(out.model_dump_json())
        finally:
            node.stdin.close()
            assert await asyncio.wait_for(node.wait(), 10) == 0
    asyncio.run(run())
