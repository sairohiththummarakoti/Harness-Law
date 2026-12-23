"""Internal value objects only. Never accept these tags as authorization on the wire."""
from typing import Annotated, Literal

from pydantic import Field

from .contract import Digest, Frozen, Ref, SourceLocator

Count = Annotated[int, Field(ge=0, le=2**53 - 1)]


class ExternalReference(Frozen):
    snapshot_ref: Ref
    artifact_ref: Ref
    digest: Digest
    locator: SourceLocator | None


class Item(Frozen):
    item_ref: Ref
    kind: Literal["original", "derived_text", "verified_fact", "extracted_fact", "approved_policy",
                  "candidate_classification", "conflict", "untrusted_tool_output", "approved_claim"]
    requirement: Literal["required", "conditional", "optional"]
    reference: ExternalReference


class Issue(Frozen):
    code: Literal["denied", "stale", "unsupported_version", "invalid_binding", "unavailable"]
    item_ref: Ref | None = None


class SelectionDecision(Frozen):
    item_ref: Ref
    outcome: Literal["include", "exclude", "defer"]
    issue: Issue | None = None


class Budget(Frozen):
    token_limit: Count
    reserved_tokens: Count
    encoding_digest: Digest


class Package(Frozen):
    package_ref: Ref
    digest: Digest
    items: tuple[Item, ...]
    tokens: Count


class Coverage(Frozen):
    required: Count
    included_required: Count
    missing_refs: tuple[Ref, ...]


class Plan(Frozen):
    plan_ref: Ref
    snapshot_ref: Ref
    budget: Budget
    packages: tuple[Package, ...]
    decisions: tuple[SelectionDecision, ...]
    issues: tuple[Issue, ...]
    coverage: Coverage
