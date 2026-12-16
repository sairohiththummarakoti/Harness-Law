"""Paper-level task: one research paper in -> one article record out.

The record holds what one article page of the authorship section (criterion vi) is written from:
byline and position, corresponding author, ORCID, contribution roles, venue and issue, dates, DOI,
research question, method, results, data statement, and whether the paper is a retracted or
non-journal item that must be left out. A frontier model writes the page from this record.
"""
import json
import re

from labels import _norm

PUBLICATION_TYPES = ["journal_article", "conference_paper", "book_chapter", "book", "preprint",
                     "editorial", "other"]

FIELDS = {
    "publication_type": "one of " + ", ".join(PUBLICATION_TYPES),
    "title": "title exactly as printed",
    "authors": "list of author names in published order",
    "beneficiary_position": "1-based position of the beneficiary in the authors list, or null",
    "corresponding_author": "true / false if the paper says who corresponds, else null",
    "orcid": "beneficiary's ORCID if printed next to his name, else null",
    "affiliation": "beneficiary's affiliation as printed, else null",
    "venue": "journal or proceedings name",
    "volume": "string or null", "issue": "string or null",
    "article_number_or_pages": "e.g. e437 or 27-36, or null",
    "issue_year": "year of the issue (integer) or null",
    "first_online": "first-online / published-online date as printed, or null",
    "doi": "DOI as printed (10.xxxx/...), or null",
    "contribution_roles": "roles the contribution statement credits to the beneficiary (by name or initials); [] if none",
    "research_question": "one sentence: what the paper asks",
    "method": "one sentence: how the authors studied it",
    "results": "list of the reported findings, with numbers as printed",
    "data_statement": "the data-availability statement in short, or null",
    "retracted": "true only if the text says the paper is retracted",
    "quotes": "list of {field, quote}: exact text supporting title, position, corresponding, roles, results",
}

TEACHER_PROMPT = """You prepare evidence records for the EB-1A authorship criterion (8 C.F.R. 204.5(h)(3)(vi)).
You get the first pages and the statements (author contributions, data availability) of ONE paper.
Return ONE JSON object with exactly these keys:
""" + "\n".join(f'- "{k}": {v}' for k, v in FIELDS.items()) + """

Rules:
1. JSON only, no prose and no code fences.
2. Use only what the text says. If something is not in the text, use null (or [] for lists).
   Never fill in a DOI, ORCID, date, volume or author from memory.
3. Contribution roles: map initials to the beneficiary only when they clearly match his name
   (e.g. "K.K." for Keshav Kaushik) and no other author has the same initials.
4. Every quote must be copied character for character from the text (at most 200 characters).
5. research_question and method are your own short sentences; results keep the paper's numbers.
"""

STUDENT_PROMPT = ("You read one research paper (first pages and statements) and return its EB-1A article "
                  "record as JSON only, with keys: " + ", ".join(FIELDS) +
                  ". Use null when the text does not say; every quote must be exact text from the paper.")

STATEMENTS = re.compile(r"author contributions?|credit authorship|contributions? statement|data availability|"
                        r"data accessibility|retract", re.I)
DOI = re.compile(r"10\.\d{4,9}/\S+")


def paper_text(chunks, max_chars=10000):
    """First chunks (title, byline, abstract) plus any statement chunks, in document order."""
    chunks = sorted(chunks, key=lambda c: c.get("chunk_index", 0))
    picked, size = [], 0
    for i, c in enumerate(chunks):
        if i < 3 or STATEMENTS.search(c.get("text") or ""):
            t = (c.get("text") or "").strip()
            if size + len(t) > max_chars:
                t = t[: max(0, max_chars - size)]
            if t:
                picked.append(t)
                size += len(t)
        if size >= max_chars:
            break
    name = chunks[0].get("file_name", "n/a") if chunks else "n/a"
    return f"Document: {name}\n\n" + "\n\n[...]\n\n".join(picked)


def message(text, beneficiary):
    return f"Beneficiary: {beneficiary or 'unknown'}\n\n{text}"


def _in(value, source):
    return _norm(value) in source


def check(rec, text, beneficiary=""):
    """(clean_record, None) or (None, reason). Anything that could be invented must be in the text."""
    if rec is None:
        return None, "not_json"
    missing = [k for k in FIELDS if k not in rec]
    if missing:
        return None, f"missing:{missing[0]}"
    source = _norm(text)
    if rec["publication_type"] not in PUBLICATION_TYPES:
        return None, f"bad_publication_type:{rec['publication_type']}"
    if not isinstance(rec["title"], str) or not _in(rec["title"], source):
        return None, "title_not_in_text"
    authors = rec["authors"]
    if not isinstance(authors, list) or not all(isinstance(a, str) and a.strip() for a in authors):
        return None, "bad_authors"
    pos = rec["beneficiary_position"]
    if pos is not None:
        if not isinstance(pos, int) or not 1 <= pos <= len(authors):
            return None, "bad_position"
        surname = (beneficiary.split()[-1] if beneficiary else "").lower()
        if surname and surname not in authors[pos - 1].lower():
            return None, "position_not_beneficiary"
    for key in ("doi", "orcid"):
        v = rec[key]
        if v is not None and (not isinstance(v, str) or not _in(v, source)):
            return None, f"{key}_not_in_text"
    if rec["doi"] is not None and not DOI.fullmatch(rec["doi"].strip()):
        return None, "bad_doi"
    for key in ("contribution_roles", "results", "quotes"):
        if not isinstance(rec[key], list):
            return None, f"{key}_not_list"
    for q in rec["quotes"]:
        if not isinstance(q, dict) or not isinstance(q.get("quote"), str) or not _in(q["quote"], source):
            return None, "quote_not_in_text"
    if not isinstance(rec["retracted"], bool):
        return None, "bad_retracted"
    if rec["retracted"] and "retract" not in source:
        return None, "retraction_not_in_text"
    if rec["corresponding_author"] is not None and not isinstance(rec["corresponding_author"], bool):
        return None, "bad_corresponding"
    return {k: rec[k] for k in FIELDS}, None


def to_example(text, rec, beneficiary):
    return {"messages": [
        {"role": "system", "content": STUDENT_PROMPT},
        {"role": "user", "content": message(text, beneficiary)},
        {"role": "assistant", "content": json.dumps(rec, ensure_ascii=False)},
    ]}
