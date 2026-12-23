"""The task the Harness model learns: one evidence chunk in -> one JSON label out.

The teacher (Amazon Ergo) gets TEACHER_PROMPT; the student (Qwen3 1.7B) is trained with the
short STUDENT_PROMPT, which is also what it gets at runtime. check() decides whether a teacher
answer is good enough to become a training example.
"""
import json
import re

CRITERIA = [
    "awards", "membership", "published_material", "judging", "original_contribution",
    "scholarly_articles", "exhibitions", "leading_role", "high_remuneration",
    "commercial_success", "none",
]

FACT_TYPES = [
    "title", "author", "author_position", "corresponding_author", "orcid", "contribution",
    "venue", "audience", "date", "doi", "citations", "retraction", "award", "organization",
    "role", "metric", "amount", "outlet", "circulation", "person", "other",
]

STUDENT_PROMPT = (
    "You read one chunk of EB-1A evidence and return JSON only: "
    '{"criterion": <one of ' + ", ".join(CRITERIA) + '>, '
    '"facts": [{"type": <fact type>, "value": <short value>, "quote": <exact text from the chunk>}], '
    '"beneficiary_named": <true|false>}. '
    "Every quote must be copied exactly from the chunk. If the chunk supports no criterion, "
    'use "none" and an empty facts list.'
)

TEACHER_PROMPT = f"""You label evidence for EB-1A (US extraordinary ability) petitions.
You get one chunk of text from one evidence document (a research paper, an award letter, a press
article, a reviewer invitation, and so on). Decide which ONE EB-1A criterion this chunk best
supports, and list the facts in it that a lawyer would cite.

Criteria (use these exact names):
- awards: nationally or internationally recognised prizes or awards for excellence
- membership: membership in associations that require outstanding achievement
- published_material: articles ABOUT the person in professional or major media
- judging: the person judged others' work (peer reviewer, editor, jury, thesis examiner)
- original_contribution: original work of major significance (adoption, citations, patents, impact)
- scholarly_articles: the person AUTHORED scholarly articles (title, venue, year, authors, DOI)
- exhibitions: display of the person's work at exhibitions or showcases
- leading_role: leading or critical role for a distinguished organisation
- high_remuneration: high salary compared with others in the field
- commercial_success: commercial success in the performing arts
- none: the chunk supports no criterion (method details, references list, boilerplate)

Fact types: {", ".join(FACT_TYPES)}.

Rules:
1. Return JSON only, no prose and no code fences:
   {{"criterion": "...", "facts": [{{"type": "...", "value": "...", "quote": "..."}}], "beneficiary_named": true}}
2. Every "quote" must be copied character for character from the chunk (at most 200 characters).
   Never invent or paraphrase a quote. If you cannot quote it, leave the fact out.
3. "value" is the short normalised fact (for example "IEEE Access", "2023", "412 citations").
4. Use at most 8 facts. Prefer facts that prove the criterion: names, venues, dates, numbers.
5. "beneficiary_named" is true only if the chunk names the beneficiary given below.
6. A chunk of method details, equations, or a reference list is "none" with no facts,
   unless it states the beneficiary's own authorship, award, or review role.
"""

FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def chunk_text(chunk):
    """The text the model sees: the same 'Document | Section | Pages' header rag_answer uses."""
    pages = ", ".join(map(str, chunk.get("pages") or [])) or "n/a"
    section = " > ".join(chunk.get("headings") or []) or "n/a"
    name = chunk.get("file_name") or "n/a"
    return f"Document: {name} | Section: {section} | Pages: {pages}\n\n{(chunk.get('text') or '').strip()}"


def teacher_message(chunk, beneficiary):
    return f"Beneficiary: {beneficiary or 'unknown'}\n\n{chunk_text(chunk)}"


def parse(raw):
    """First JSON object in the teacher's answer, or None."""
    if not raw:
        return None
    text = FENCE.sub("", raw.strip())
    start = text.find("{")
    if start < 0:
        return None
    try:
        obj, _ = json.JSONDecoder().raw_decode(text[start:])
        return obj if isinstance(obj, dict) else None
    except ValueError:
        return None


def _norm(s):
    s = (s or "").replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    s = s.replace("–", "-").replace("—", "-").replace("­", "")
    return re.sub(r"\s+", " ", s).strip().lower()


def check(label, chunk):
    """(clean_label, None) if usable as a training target, else (None, reason)."""
    if label is None:
        return None, "not_json"
    crit = label.get("criterion")
    if crit not in CRITERIA:
        return None, f"bad_criterion:{crit}"
    facts = label.get("facts")
    if facts is None:
        facts = []
    if not isinstance(facts, list):
        return None, "facts_not_list"
    if len(facts) > 8:
        return None, "too_many_facts"
    source = _norm(chunk.get("text"))
    clean = []
    for f in facts:
        if not isinstance(f, dict) or not all(isinstance(f.get(k), str) and f.get(k).strip()
                                              for k in ("type", "value", "quote")):
            return None, "bad_fact_shape"
        if f["type"] not in FACT_TYPES:
            return None, f"bad_fact_type:{f['type']}"
        if _norm(f["quote"]) not in source:
            return None, "quote_not_in_chunk"
        clean.append({"type": f["type"], "value": f["value"].strip(), "quote": f["quote"].strip()})
    if crit != "none" and not clean:
        return None, "criterion_without_facts"
    named = label.get("beneficiary_named")
    if not isinstance(named, bool):
        return None, "bad_beneficiary_named"
    return {"criterion": crit, "facts": clean, "beneficiary_named": named}, None


def to_example(chunk, label, beneficiary):
    """One training example in chat format (MLX-LM, TRL/Unsloth and SageMaker all read this).
    The student gets the same input as the teacher (beneficiary + chunk), so it can learn
    beneficiary_named; at runtime the worker knows the applicant's name too."""
    return {"messages": [
        {"role": "system", "content": STUDENT_PROMPT},
        {"role": "user", "content": teacher_message(chunk, beneficiary)},
        {"role": "assistant", "content": json.dumps(label, ensure_ascii=False)},
    ]}
