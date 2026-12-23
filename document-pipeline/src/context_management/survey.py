"""Deterministic fan-out metadata. No artifact bodies or credentials in work or results."""
from dataclasses import dataclass
from hashlib import sha256
import json
from typing import NotRequired, TypedDict

from langgraph.types import Send

from .artifacts import ArtifactError, Artifacts

WIDTH = 4
MAX_WAVES = 50
TARGET_BYTES = 256 * 1024


class Work(TypedDict):
    snapshot_ref: str
    wave: int
    partition: str


class Result(TypedDict):
    digest: str
    count: int
    units: int
    issues: list[str]
    unavailable: NotRequired[list[int]]


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def merge_results(left: dict[str, Result], right: dict[str, Result]) -> dict[str, Result]:
    merged = dict(left)
    for key, value in right.items():
        if key in merged and merged[key] != value:
            merged[key] = Result(digest="0" * 64, count=0, units=0, issues=["INVARIANT_FAILURE"])
        else:
            merged[key] = value
    return dict(sorted(merged.items()))


def result_key(work: Work) -> str:
    return f"{work['snapshot_ref']}:{work['wave']}:{work['partition']}"


def partition(measurements):
    """Greedy in stable source order, bounded by both input bytes and sources."""
    groups, group, weight = [], [], 0
    limit = min(4, max(1, len(measurements) // WIDTH))
    for ref, cost in sorted(measurements):
        if group and (weight + cost > TARGET_BYTES or len(group) >= limit):
            groups.append(tuple(group))
            group, weight = [], 0
        group.append(ref)
        weight += cost
    if group:
        groups.append(tuple(group))
    return tuple(groups)


@dataclass(frozen=True)
class Survey:
    artifacts: Artifacts
    groups: tuple[tuple[str, ...], ...]

    def work(self, wave: int):
        start = wave * WIDTH
        return {digest(group): group for group in self.groups[start:start + WIDTH]}

    def unavailable_sources(self, results: dict[str, Result]) -> set[str]:
        # Expand partition-local offsets only inside the authorized invocation.
        missing = set()
        for index, group in enumerate(self.groups):
            work = Work(snapshot_ref=self.artifacts.snapshot, wave=index // WIDTH, partition=digest(group))
            result = results[result_key(work)]
            missing.update(group[i] for i in result.get("unavailable", ()))
        return missing


def dispatch(state):
    return {"wave": state["cursor"] // WIDTH}


def sends(state, runtime):
    return [Send("inspect_partition", Work(snapshot_ref=state["snapshot_ref"], wave=state["wave"],
                                           partition=key))
            for key in runtime.context.survey.work(state["wave"])]


async def inspect_partition(work: Work, runtime):
    survey = runtime.context.survey
    if work["snapshot_ref"] != survey.artifacts.snapshot:
        return {}
    group = survey.work(work["wave"]).get(work["partition"])
    if not group:
        return {}
    records, issues, units, unavailable = [], set(), 0, []
    for index, ref in enumerate(group):
        try:
            doc = await survey.artifacts.load_reference(ref)
            records.append((ref, doc.extraction, len(doc.units), doc.gaps, doc.variant))
            units += len(doc.units)
            if doc.extraction == "partial":
                issues.add("PARTIAL")
        except ArtifactError as error:
            unavailable.append(index)
            issue = str(error)
            records.append((ref, issue))
            issues.add(issue)
            if issue in {"DENIED", "STALE"}:
                break
    result = Result(digest=digest(records), count=len(records), units=units, issues=sorted(issues))
    if unavailable:
        result["unavailable"] = unavailable
    return {"results_by_id": {result_key(work): result}}


def reconcile_wave(state, runtime):
    survey = runtime.context.survey
    wave = state["wave"]
    groups = survey.work(wave)
    expected = {result_key(Work(snapshot_ref=state["snapshot_ref"], wave=wave, partition=k)): len(g)
                for k, g in groups.items()}
    results = state["results_by_id"]
    prior = {result_key(Work(snapshot_ref=state["snapshot_ref"], wave=w, partition=k))
             for w in range(wave) for k in survey.work(w)}
    if not expected or set(results) != prior | expected.keys():
        return {"status": "INCOMPLETE", "issues": ("PARTITION_MISMATCH",)}
    keys = sorted(results)
    issues = tuple(sorted({reason for k in keys for reason in results[k]["issues"]}))
    for terminal in ("INVARIANT_FAILURE", "DENIED", "STALE"):
        if terminal in issues:
            return {"status": terminal, "issues": issues}
    if any(results[k]["count"] != n for k, n in expected.items()):
        return {"status": "INCOMPLETE", "issues": ("PARTITION_MISMATCH",)}
    cursor = state["cursor"] + len(groups)
    surveyed = sum(results[k]["count"] for k in keys)
    if cursor < len(survey.groups):
        if wave + 1 >= runtime.context.max_waves:
            return {"status": "INCOMPLETE", "issues": (*issues, "WAVE_LIMIT")}
        status = "NEXT_WAVE"
    elif surveyed != state["source_count"]:
        return {"status": "INCOMPLETE", "issues": ("PARTITION_MISMATCH",)}
    elif state["pending_count"]:
        status = "PENDING_INPUT"
    else:
        status = "INCOMPLETE" if issues else "INSPECTED"
    return {"cursor": cursor, "surveyed": surveyed, "issues": issues, "status": status,
            "survey_digest": digest([(k, results[k]) for k in keys])}
