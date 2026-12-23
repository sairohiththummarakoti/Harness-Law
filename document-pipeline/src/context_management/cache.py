"""Process-local memoization of immutable, redacted results. No grants or raw content."""
from collections import Counter, OrderedDict
from hashlib import sha256
import json
from threading import Lock
from time import monotonic

from .contract import Digest, Frozen
from .models import Count
from .selection import Batch, Preview, fingerprint

ALGORITHM = "context-selection-08.1"


class Cost(Frozen):
    tokens: Count
    field_digest: Digest


def key(*parts):
    return sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def selection_key(job, projection, policy, survey_digest, limits):
    # The header binds scope, case, revision, folder, manifest, task, criterion, stage and config.
    return key(ALGORITHM, fingerprint(job), fingerprint(projection), survey_digest,
               fingerprint(policy) if policy else None, fingerprint(limits) if limits else None)


def cost_key(job, item, receipt, limits, tokenizer):
    # Deliberately omit snapshot, budget and unrelated associations. The exact serialized
    # passage fields depend only on this scoped source, conversion, ordinal and renderer.
    return key("json-lines-v1", job.scopeRef, job.caseId, item.source_ref, item.source_version,
               receipt, item.ordinal, item.content_digest, limits.model, limits.version, tokenizer)


class ScopedCache:
    def __init__(self, *, entries=256, byte_limit=4*1024*1024, ttl=300, clock=monotonic):
        if not all(type(v) is int and v > 0 for v in (entries, byte_limit, ttl)):
            raise ValueError("invalid_cache_limit")
        self._entries, self._limit, self._ttl = entries, byte_limit, ttl
        self._clock, self._lock = clock, Lock()
        self._data, self._size = OrderedDict(), 0
        self.hits = Counter()

    def _drop(self, k):
        _, data = self._data.pop(k)
        self._size -= len(data)

    def _expire(self):
        now = self._clock()
        for k in [k for k, (until, _) in self._data.items() if until <= now]:
            self._drop(k)

    def purge(self, scope):
        with self._lock:
            for k in [k for k in self._data if k[0] == key(scope)]:
                self._drop(k)

    async def get(self, scope, dependency, kind, guard):
        await guard()
        if kind not in (Cost, Batch, Preview):
            raise ValueError("invalid_cache_type")
        k = (key(scope), kind.__name__, key(dependency))
        with self._lock:
            self._expire()
            entry = self._data.get(k)
            if entry is None:
                return None
            self._data.move_to_end(k)
        value = kind.model_validate_json(entry[1])
        await guard()
        with self._lock:
            if self._data.get(k) is not entry or self._clock() >= entry[0]:
                return None
            self.hits[k[1]] += 1
        return value

    async def put(self, scope, dependency, value, guard):
        if type(value) not in (Cost, Batch, Preview):
            raise ValueError("invalid_cache_type")
        data = value.model_dump_json().encode()
        if len(data) > self._limit:
            return
        k = (key(scope), type(value).__name__, key(dependency))
        await guard()
        with self._lock:
            self._expire()
            if k in self._data:
                if self._data[k][1] != data:
                    raise ValueError("cache_conflict")
                return
            while len(self._data) >= self._entries or self._size + len(data) > self._limit:
                self._drop(next(iter(self._data)))
            self._data[k] = (self._clock() + self._ttl, data)
            self._size += len(data)
