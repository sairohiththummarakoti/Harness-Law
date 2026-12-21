"""Scenario router: picks one scenario from the scenario library (src/scenarios/*.yaml) for a request.

A scenario is one type of EB-1A applicant (researcher, founder, artist...): the criteria that type
usually relies on, the search queries for each criterion and extra answer instructions. Adding a
scenario is adding a YAML file; no code change.

Order of decision:
  1. an explicit scenario id in the request (the portal or an attorney chose it);
  2. the best match on the case's claimed criteria and the profile keywords (case field + question);
  3. the "general" scenario.
The criteria the QUESTION is about are detected separately (criteria_in), so the context manager can
search per criterion.
"""
import functools
import os
import re
from dataclasses import dataclass, field

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
SCENARIO_DIR = os.environ.get("SCENARIO_DIR", os.path.join(HERE, "scenarios"))
CRITERIA = ("i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x")

# Words that show which EB-1A criterion a question is about.
CRITERION_WORDS = {
    "i": ["award", "prize", "medal", "honor", "honour", "recognition"],
    "ii": ["member", "membership", "fellow", "society", "association", "elected"],
    "iii": ["press", "media", "news", "newspaper", "magazine", "interview", "featured", "coverage"],
    "iv": ["review", "reviewer", "referee", "judge", "judging", "editorial", "panel", "jury"],
    "v": ["contribution", "citation", "cited", "impact", "adopted", "patent", "innovation", "significance"],
    "vi": ["publication", "published", "paper", "article", "journal", "conference", "authored", "book"],
    "vii": ["exhibition", "exhibit", "gallery", "showcase", "museum"],
    "viii": ["role", "lead", "leading", "founder", "director", "head", "critical", "position", "manager",
             "president", "chief", "ceo", "cto", "principal investigator"],
    "ix": ["salary", "compensation", "pay", "paid", "remuneration", "income", "wage"],
    "x": ["box office", "sales", "streams", "streaming", "revenue", "tickets", "commercial"],
}


@dataclass(frozen=True)
class Scenario:
    id: str
    version: int
    description: str
    criteria: tuple
    profile_keywords: tuple = ()
    search_queries: dict = field(default_factory=dict)
    instructions: str = ""

    @property
    def ref(self):
        return f"{self.id}@{self.version}"


def _load(path):
    with open(path, encoding="utf-8") as f:
        d = yaml.safe_load(f)
    crit = tuple(c for c in d.get("criteria") or () if c in CRITERIA)
    if not d.get("id") or not crit:
        raise ValueError(f"{path}: a scenario needs an id and at least one criterion (i..x)")
    return Scenario(id=d["id"], version=int(d.get("version", 1)), description=d.get("description", ""),
                    criteria=crit, profile_keywords=tuple(k.lower() for k in d.get("profile_keywords") or ()),
                    search_queries={k: list(v) for k, v in (d.get("search_queries") or {}).items()},
                    instructions=(d.get("instructions") or "").strip())


@functools.lru_cache(maxsize=1)
def library(folder=SCENARIO_DIR):
    out = {}
    for name in sorted(os.listdir(folder)):
        if name.endswith((".yaml", ".yml")):
            s = _load(os.path.join(folder, name))
            out[s.id] = s
    if "general" not in out:
        raise ValueError("the scenario library needs a 'general' fallback scenario")
    return out


def _words(text):
    return " " + re.sub(r"[^a-z0-9]+", " ", (text or "").lower()) + " "


PLURALS = ("", "s", "es")
VERB_FORMS = PLURALS + ("d", "ed", "ing")


def _has(text, word, forms=PLURALS):
    """Whole word or phrase, or one of its forms ("award" matches "awards", "engineer" not "engineering")."""
    return any(f" {word}{f} " in text for f in forms)


def criteria_in(question):
    """EB-1A criteria the question is about, in i..x order (empty = no clear criterion)."""
    text = _words(question)
    return [c for c in CRITERIA if any(_has(text, w, VERB_FORMS) for w in CRITERION_WORDS[c])]


def pick(question="", scenario_id=None, case_criteria=None, case_field=""):
    """Returns (scenario, reason)."""
    lib = library()
    if scenario_id:
        if scenario_id in lib:
            return lib[scenario_id], "requested"
        return lib["general"], f"unknown scenario {scenario_id!r}"
    text = _words(f"{case_field} {question}")
    claimed = set(case_criteria or ())
    best, best_score = None, 0.0
    for s in lib.values():
        if s.id == "general":
            continue
        score = 2.0 * sum(1 for k in s.profile_keywords if _has(text, k))
        if claimed:
            score += 3.0 * len(claimed & set(s.criteria)) / len(set(s.criteria))
        if score > best_score:
            best, best_score = s, score
    if best is None or best_score < 2.0:
        return lib["general"], "no clear match"
    return best, f"matched (score {best_score:.1f})"
