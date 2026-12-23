"""Offline, single-host durability only. Identity and live pins remain portal-owned."""
from contextlib import asynccontextmanager, contextmanager, closing
from hashlib import sha256
import sqlite3
from time import time
from typing import Protocol

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from .coverage import Baseline, Publication, Report, report
from .inventory import Snapshot, StaleSnapshot
from .packing import ContextPlan, Delivery, Limits, PackingError
from .planning import Draft
from .selection import Batch, Preview, fingerprint


class CoverageStore(Protocol):
    async def register(self, job: Snapshot, resume_digest: str | None = None): ...
    async def put(self, job, key, value): ...
    async def read(self, job, key): ...
    async def publish(self, job, publication: Publication): ...
    async def deliver(self, job, plan, index: int) -> Delivery: ...
    async def acknowledge(self, job, receipt: Delivery, result: str) -> bool: ...
    async def report(self, job) -> Report: ...


@asynccontextmanager
async def durable_saver(path, *, production=False):
    if production or not path or str(path) == ":memory:":
        raise RuntimeError("DURABLE_BACKEND_REQUIRED")
    async with AsyncSqliteSaver.from_conn_string(str(path)) as saver:
        await saver.setup()
        yield saver


class LocalLedger:
    def __init__(self, path, portal, *, retention=86400, clock=time):
        if type(retention) is not int or not 1 <= retention <= 86400:
            raise ValueError("invalid_retention")
        self.retention, self.clock = retention, clock
        self.path, self.portal = path, portal
        with closing(sqlite3.connect(path)) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS objects(
                    run TEXT, id TEXT, kind TEXT, digest TEXT, payload TEXT, PRIMARY KEY(run,id));
                CREATE TABLE IF NOT EXISTS publications(
                    run TEXT PRIMARY KEY, digest TEXT, payload TEXT);
                CREATE TABLE IF NOT EXISTS deliveries(
                    run TEXT, batch TEXT, attempt INTEGER, result TEXT, PRIMARY KEY(run,batch,attempt));
                CREATE TABLE IF NOT EXISTS lifetime(run TEXT PRIMARY KEY, expires REAL);
                CREATE TABLE IF NOT EXISTS resumes(run TEXT, nonce TEXT, expires REAL, PRIMARY KEY(run,nonce));
            """)

    async def _run(self, job):
        expected = await self.portal.authorize(job.runRef)
        if not expected:
            raise PermissionError
        binding = await self.portal.resolve_run(job.runRef)
        raw = await self.portal.read_authorized(job.runRef)
        if binding.scope_ref != job.scopeRef:
            raise PermissionError
        if (binding.digest != expected or sha256(raw).hexdigest() != expected
                or Snapshot.model_validate_json(raw) != job):
            raise StaleSnapshot
        now = self.clock()
        with self._transaction() as db:
            db.execute("INSERT OR IGNORE INTO lifetime VALUES(?,?)", (binding.thread, now + self.retention))
            if db.execute("SELECT expires FROM lifetime WHERE run=?", (binding.thread,)).fetchone()[0] <= now:
                raise StaleSnapshot
        return binding.thread

    async def register(self, job, resume_digest=None):
        run = await self._run(job)
        if resume_digest:
            now = self.clock()
            with self._transaction() as db:
                db.execute("DELETE FROM resumes WHERE expires<=?", (now,))
                if not db.execute("INSERT OR IGNORE INTO resumes VALUES(?,?,?)",
                                  (run, resume_digest, now + 120)).rowcount:
                    raise StaleSnapshot

    async def purge_expired(self, saver):
        """Trusted offline maintenance with graph workers stopped. No caller-selected thread IDs."""
        with self._transaction() as db:
            runs = [r for r, in db.execute("SELECT run FROM lifetime WHERE expires<=?", (self.clock(),))]
            for run in runs:
                for table in ("objects", "publications", "deliveries", "resumes"):
                    db.execute(f"DELETE FROM {table} WHERE run=?", (run,))
        for run in runs:
            await saver.adelete_thread(run)
        return len(runs)

    @contextmanager
    def _transaction(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def _types():
        return {cls.__name__: cls for cls in (Baseline, Batch, Preview, Limits, Draft, ContextPlan, Publication)}

    async def put(self, job, key, value):
        run = await self._run(job)
        kind = type(value).__name__
        if type(value) != self._types().get(kind):
            raise PackingError("INVALID_PLAN")
        with self._transaction() as db:
            db.execute("INSERT OR IGNORE INTO objects VALUES(?,?,?,?,?)",
                       (run, key, kind, fingerprint(value), value.model_dump_json()))
            if db.execute("SELECT kind,digest FROM objects WHERE run=? AND id=?", (run, key)).fetchone() != (
                    kind, fingerprint(value)):
                raise StaleSnapshot

    put_if_identical = put

    async def read(self, job, key):
        run = await self._run(job)
        with self._transaction() as db:
            row = db.execute("SELECT kind,digest,payload FROM objects WHERE run=? AND id=?", (run, key)).fetchone()
            if not row:
                raise PermissionError
            value = self._types()[row[0]].model_validate_json(row[2])
            if fingerprint(value) != row[1]:
                raise StaleSnapshot
            return value

    async def publish(self, job, publication):
        run = await self._run(job)
        a = publication.assignment
        if (a.scope, a.snapshot, a.criterion, a.stage, a.request) != (
                job.scopeRef, job.snapshotRef, job.criterion, job.stage, await self.portal.authorize(job.runRef)):
            raise StaleSnapshot
        with self._transaction() as db:
            db.execute("INSERT OR IGNORE INTO publications VALUES(?,?,?)",
                       (run, fingerprint(publication), publication.model_dump_json()))
            if self._published(db, run) != publication:
                raise StaleSnapshot

    @staticmethod
    def _published(db, run):
        row = db.execute("SELECT digest,payload FROM publications WHERE run=?", (run,)).fetchone()
        if not row:
            raise PermissionError
        pub = Publication.model_validate_json(row[1])
        if fingerprint(pub) != row[0]:
            raise StaleSnapshot
        return pub

    @staticmethod
    def _receipt(pub, batch, attempt):
        a = pub.assignment
        return Delivery(scope=a.scope, snapshot=a.snapshot, criterion=a.criterion, stage=a.stage,
                        plan_digest=a.plan_digest, batch_id=batch, attempt=attempt)

    async def deliver(self, job, plan, index):
        run = await self._run(job)
        with self._transaction() as db:
            pub = self._published(db, run)
            if (fingerprint(plan) != pub.assignment.plan_digest or type(index) is not int
                    or not 0 <= index < len(pub.batches)):
                raise StaleSnapshot
            batch = pub.batches[index][0]
            row = db.execute("SELECT attempt,result FROM deliveries WHERE run=? AND batch=? ORDER BY attempt DESC",
                             (run, batch)).fetchone()
            if row and row[1] != "failed":
                return self._receipt(pub, batch, row[0])
            attempt = row[0] + 1 if row else 1
            db.execute("INSERT INTO deliveries VALUES(?,?,?,NULL)", (run, batch, attempt))
            return self._receipt(pub, batch, attempt)

    async def acknowledge(self, job, receipt, result):
        run = await self._run(job)
        if type(result) is not str or result not in ("success", "failed"):
            raise PackingError("CONFLICT")
        with self._transaction() as db:
            pub = self._published(db, run)
            batch = receipt.batch_id
            row = db.execute("SELECT attempt,result FROM deliveries WHERE run=? AND batch=? ORDER BY attempt DESC",
                             (run, batch)).fetchone()
            if (not row or batch not in dict(pub.batches) or receipt != self._receipt(pub, batch, row[0])):
                raise StaleSnapshot
            if row[1] is not None:
                if row[1] != result:
                    raise PackingError("CONFLICT")
                return False
            db.execute("UPDATE deliveries SET result=? WHERE run=? AND batch=? AND attempt=? AND result IS NULL",
                       (result, run, batch, row[0]))
            return True

    async def report(self, job):
        run = await self._run(job)
        with self._transaction() as db:
            pub = self._published(db, run)
            events = dict(db.execute("SELECT batch,result FROM deliveries WHERE run=? ORDER BY attempt", (run,)))
            return report(pub, events)
