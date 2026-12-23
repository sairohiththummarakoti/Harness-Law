"""Pure selection over immutable, scoped descriptors. No text-based routing or legal inference."""
from hashlib import sha256
from typing import Annotated, Literal, Self, get_args

from pydantic import Field, model_validator

from .contract import Criterion, Digest, Frozen, Ref
from .inventory import SelectionStage
from .units import Unit

ProfileField = Literal["fullName", "priorNames", "country", "field", "role", "organization", "timeline"]
RecordKind = Literal["verified_fact", "extracted_fact", "conflict", "limitation", "approved_claim",
                     "exhibit", "error", "feedback", "dependency", "candidate_classification", "untrusted_tool_output"]
Kind = Literal[RecordKind, "control", "inventory", "profile", "passage", "approved_policy"]
Priority = Literal["mandatory", "conditional", "optional"]
Reason = Literal["CONTROL", "INVENTORY", "POLICY", "ADVERSE", "REQUIRED_SOURCE", "COMPETING",
                 "STAGE_REQUIRED", "STAGE_CONTEXT", "PROFILE_MATCH", "RANKED", "BELOW_LIMIT",
                 "OUT_OF_STAGE", "UNTRUSTED", "UNASSIGNED", "OTHER_CRITERION", "UNAVAILABLE",
                 "ADVERSE_UNAVAILABLE"]
Signal = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Ordinal = Annotated[int, Field(ge=0)]


def fingerprint(value: Frozen) -> str:
    return sha256(value.model_dump_json().encode()).hexdigest()


def handle(*parts: object) -> str:
    import json
    return "ref_" + sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()[:32]


class Profile(Frozen):
    criterion: Criterion
    topics: tuple[str, ...]
    fields: tuple[ProfileField, ...]


# Native IDs in lib/model.ts. Topics are supplied metadata, never extracted from text here.
PROFILES = (
    Profile(criterion="C01", topics=("recipient", "issuer", "selection", "recognition"), fields=("fullName", "field")),
    Profile(criterion="C02", topics=("membership_type", "admission", "basis"), fields=("fullName", "field")),
    Profile(criterion="C03", topics=("applicant_reference", "publication", "independent_coverage"), fields=("fullName", "priorNames")),
    Profile(criterion="C04", topics=("invitation", "completion"), fields=("fullName", "field")),
    Profile(criterion="C05", topics=("attribution", "adoption", "independent_impact", "contrary"), fields=("fullName", "field")),
    Profile(criterion="C06", topics=("identifier", "byline", "publication", "alias", "duplicate_edition"), fields=("fullName", "priorNames")),
    Profile(criterion="C07", topics=("work", "exhibition", "venue", "date", "visual_reference"), fields=("fullName", "field")),
    Profile(criterion="C08", topics=("responsibility", "outcome", "organization"), fields=("role", "organization")),
    Profile(criterion="C09", topics=("currency", "period", "location", "compensation", "comparator"), fields=("country", "role")),
    Profile(criterion="C10", topics=("receipt", "date", "attribution", "work"), fields=("fullName", "field")),
)


class Rule(Frozen):
    stage: SelectionStage
    required: tuple[Kind, ...]
    supporting: tuple[Kind, ...]
    policy: bool = False


RULES = (
    Rule(stage="evidence_review", required=("passage",), supporting=("extracted_fact", "verified_fact")),
    Rule(stage="assessment", required=("verified_fact",), supporting=("passage", "limitation"), policy=True),
    Rule(stage="conflict_resolution", required=("conflict",), supporting=("passage", "verified_fact", "extracted_fact")),
    Rule(stage="claim_generation", required=("verified_fact", "limitation"), supporting=("passage",), policy=True),
    Rule(stage="drafting", required=("approved_claim", "exhibit"), supporting=("limitation",)),
    Rule(stage="validation", required=("passage", "approved_claim"), supporting=("exhibit", "verified_fact"), policy=True),
    Rule(stage="repair", required=("error",), supporting=("passage", "limitation"), policy=True),
    Rule(stage="incremental_regeneration", required=("feedback",), supporting=("dependency", "approved_claim", "passage")),
)


class Config(Frozen):
    profiles: tuple[Profile, ...] = PROFILES
    rules: tuple[Rule, ...] = RULES
    weights: tuple[int, int, int] = (50, 30, 20)
    optional_limit: Annotated[int, Field(ge=0, le=200)] = 12

    @model_validator(mode="after")
    def validate_config(self) -> Self:
        if self.profiles != PROFILES or self.rules != RULES or len(self.rules) != len(get_args(SelectionStage)):
            raise ValueError("unknown_mapping")
        if min(self.weights) < 0 or sum(self.weights) != 100:
            raise ValueError("invalid_weights")
        return self

    def resolve(self, criterion: str, stage: str) -> tuple[Profile, Rule]:
        return (next(p for p in self.profiles if p.criterion == criterion),
                next(r for r in self.rules if r.stage == stage))


class Signals(Frozen):
    relevance: Signal | None = None
    independence: Signal | None = None
    recency: Signal | None = None


class Traits(Frozen):
    group_ref: Ref | None = None
    topic: str | None = None
    adverse: bool = False
    competing: bool = False
    changed: bool = False
    affected: bool = False
    required: bool = False
    signals: Signals = Signals()

    @model_validator(mode="after")
    def vocabulary(self) -> Self:
        if self.topic is not None and not any(self.topic in p.topics for p in PROFILES):
            raise ValueError("unknown_topic")
        return self


class Descriptor(Frozen):
    item_ref: Ref
    record_ref: Ref | None = None
    kind: Kind
    version: Digest
    content_digest: Digest
    source_ref: Ref | None = None
    source_version: Digest | None = None
    ordinal: Ordinal | None = None
    traits: Traits = Traits()
    profile_field: ProfileField | None = None
    duplicate_of: Ref | None = None

    @model_validator(mode="after")
    def canonical_locator(self) -> Self:
        if self.kind == "passage":
            if (not self.source_ref or self.source_version != self.version or self.ordinal is None
                    or self.item_ref != handle("passage", self.source_ref, self.version, self.ordinal)):
                raise ValueError("invalid_locator")
        elif self.ordinal is not None or self.duplicate_of is not None:
            raise ValueError("invalid_locator")
        return self


class Decision(Frozen):
    item: Descriptor
    priority: Priority
    included: bool
    reason: Reason
    score: Signal | None = None


class Obligation(Frozen):
    source_ref: Ref
    version: Digest
    criterion: Criterion
    reason: Literal["REQUIRED_SOURCE", "UNASSIGNED", "OTHER_CRITERION", "UNAVAILABLE", "ADVERSE_UNAVAILABLE"]


class Batch(Frozen):
    snapshot_ref: Ref
    manifest_ref: Ref
    request_digest: Digest
    criterion: Criterion
    stage: SelectionStage
    candidates: tuple[Descriptor, ...]
    coverage: tuple[Obligation, ...]


class Preview(Frozen):
    snapshot_ref: Ref
    manifest_ref: Ref
    request_digest: Digest
    config_digest: Digest
    criterion: Criterion
    stage: SelectionStage
    decisions: tuple[Decision, ...]
    coverage: tuple[Obligation, ...]


def passage(source: Ref, version: Digest, ordinal: int, unit: Unit, traits: Traits,
            duplicate_of: Ref | None = None) -> Descriptor:
    # Ordinal is relative to the pinned canonical extraction, not a guessed page.
    return Descriptor(item_ref=handle("passage", source, version, ordinal), kind="passage",
                      version=version, content_digest=sha256(unit.text.encode()).hexdigest(),
                      source_ref=source, source_version=version, ordinal=ordinal,
                      traits=traits, duplicate_of=duplicate_of)


def priority(item: Descriptor, rule: Rule, profile: Profile) -> tuple[Priority, Reason, bool]:
    kind, flags = item.kind, item.traits
    if kind in ("candidate_classification", "untrusted_tool_output"):
        return "optional", "UNTRUSTED", False
    if kind == "control":
        return "mandatory", "CONTROL", True
    if kind == "inventory":
        return "mandatory", "INVENTORY", True
    if kind == "approved_policy":
        return "mandatory", "POLICY", True
    if flags.adverse:
        return "mandatory", "ADVERSE", True
    if flags.required:
        return "mandatory", "REQUIRED_SOURCE", True
    if rule.stage == "conflict_resolution" and flags.competing:
        return "mandatory", "COMPETING", True
    if ((rule.stage == "repair" and flags.affected) or
            (rule.stage == "incremental_regeneration" and flags.changed)):
        return "mandatory", "STAGE_REQUIRED", True
    if kind in rule.required:
        return "mandatory", "STAGE_REQUIRED", True
    if kind == "profile":
        return "conditional", "PROFILE_MATCH", item.profile_field in profile.fields
    if kind not in rule.supporting:
        return "optional", "OUT_OF_STAGE", False
    if flags.topic in profile.topics:
        return "conditional", "STAGE_CONTEXT", True
    return "optional", "RANKED", True


def score(signals: Signals, config: Config) -> float:
    values = (signals.relevance, signals.independence, signals.recency)
    return round(sum(w * (x if x is not None else 0) for w, x in zip(config.weights, values)) / 100, 9)


def select_context(batch: Batch, config: Config) -> Preview:
    profile, rule = config.resolve(batch.criterion, batch.stage)
    if sum(d.kind == "approved_policy" for d in batch.candidates) != int(rule.policy):
        raise ValueError("MISSING_POLICY")
    buckets = {key: [] for key in ("mandatory", "conditional", "optional")}
    excluded, seen = [], {}
    for item in batch.candidates:
        if item.item_ref in seen:
            if item != seen[item.item_ref]:
                raise ValueError("ambiguous_item")
            continue
        seen[item.item_ref] = item
        tier, reason, eligible = priority(item, rule, profile)
        decision = Decision(item=item, priority=tier, included=eligible, reason=reason)
        (buckets[tier] if eligible else excluded).append(decision)
    def order(d):
        kind = d.item.kind
        group = ("control", "inventory", "approved_policy", *rule.required)
        return (group.index(kind) if kind in group else len(group),
                d.item.traits.topic not in profile.topics, d.reason, d.item.item_ref)

    ordered = []
    for tier in ("mandatory", "conditional"):
        ordered.extend(sorted(buckets[tier], key=order))
    ranked = sorted((d.model_copy(update={"score": score(d.item.traits.signals, config)})
                     for d in buckets["optional"]), key=lambda d: (-d.score, d.item.item_ref))
    ordered.extend(ranked[:config.optional_limit])
    excluded.extend(d.model_copy(update={"included": False, "reason": "BELOW_LIMIT"})
                    for d in ranked[config.optional_limit:])
    ordered.extend(sorted(excluded, key=lambda d: d.item.item_ref))
    return Preview(snapshot_ref=batch.snapshot_ref, manifest_ref=batch.manifest_ref,
                   request_digest=batch.request_digest, config_digest=fingerprint(config),
                   criterion=batch.criterion, stage=batch.stage, decisions=tuple(ordered),
                   coverage=tuple(sorted(batch.coverage, key=lambda o: (o.source_ref, o.reason))))
