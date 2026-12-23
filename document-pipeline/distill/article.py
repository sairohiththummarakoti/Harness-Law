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
6. venue, volume, issue, article number, year and DOI must be THIS paper's, as printed in its own
   header, first page or citation line. Never take them from works it cites.
7. data_statement is the data-availability statement only (not consent, ethics or funding).
8. Give a quote for every field you fill among: title, beneficiary_position, corresponding_author,
   contribution_roles, venue, doi.
"""

STUDENT_PROMPT = ("You read one research paper (first pages and statements) and return its EB-1A article "
                  "record as JSON only, with keys: " + ", ".join(FIELDS) +
                  ". Use null when the text does not say; every quote must be exact text from the paper.")

BACK_MATTER = re.compile(r"^\s*(references|bibliography|literature cited|works cited)\b", re.I)
STATEMENTS = re.compile(r"author contributions?|credit authorship|contributions? statement|data availability|"
                        r"data accessibility|retract", re.I)
DOI = re.compile(r"10\.\d{4,9}/\S+")


REF_START = re.compile(r"\n\s*(references|bibliography)\b|\n\s*\[?1[\].]\s+[A-Z]", re.I)


def _statement(text):
    """The statement paragraph(s) of a chunk: from the first statement heading (Author Contributions,
    Data Availability, ...) up to where a reference list starts; at most 2,500 chars."""
    m = STATEMENTS.search(text)
    if not m:
        return ""
    part = text[max(0, m.start() - 20): m.start() + 2500]
    end = REF_START.search(part, 25)
    return (part[: end.start()] if end else part).strip()


def furniture_text(docling_json, pages=(1, 2), max_chars=800):
    """Page headers / footers of the first pages (journal name, volume, DOI, licence line).
    Docling keeps them out of the chunks, but they are on the page and often hold the citation."""
    seen, lines = set(), []
    for t in docling_json.get("texts", []):
        if t.get("label") not in ("page_header", "page_footer"):
            continue
        if not any(p.get("page_no") in pages for p in t.get("prov") or []):
            continue
        txt = re.sub(r"\s+", " ", t.get("text") or "").strip()
        if txt and txt.lower() not in seen:
            seen.add(txt.lower())
            lines.append(txt)
    return "\n".join(lines)[:max_chars]


def paper_text(chunks, max_chars=10000, statements_chars=3500, furniture=""):
    """Front of the paper (title, byline, abstract) plus the contribution / data statements.
    Statements get their own budget so a long front matter cannot push them out."""
    chunks = sorted(chunks, key=lambda c: c.get("chunk_index", 0))
    # The reference list holds other papers' venues and DOIs: never show it whole. But the
    # statements (MDPI: just before References) can land in a chunk headed "References",
    # so statements are searched in ALL chunks and cut where the reference list starts.
    body = [c for c in chunks if not any(BACK_MATTER.match(h or "") for h in c.get("headings") or [])]
    statements, size = [], 0
    for c in chunks[3:]:
        st = _statement(c.get("text") or "")
        if st and size < statements_chars:
            st = st[: statements_chars - size]
            statements.append(st)
            size += len(st)
    front, budget = [], max_chars - size
    for c in body[:3]:
        t = (c.get("text") or "").strip()[: max(0, budget)]
        if t:
            front.append(t)
            budget -= len(t)
    # No file name: it is not evidence, and IDs in it were mistaken for citation details.
    head = f"Page header/footer lines (pages 1-2):\n{furniture}\n\n" if furniture else ""
    return head + "\n\n[...]\n\n".join(front + statements)


def message(text, beneficiary):
    return f"Beneficiary: {beneficiary or 'unknown'}\n\n{text}"


def _loose(s):
    """Letters and digits only: survives line breaks, hyphenation and spacing in extracted text."""
    return re.sub(r"[^a-z0-9]", "", _norm(s))


def _in(value, source):
    return _loose(value) in source


CORE = {"title", "authors", "beneficiary_position", "corresponding_author", "contribution_roles", "venue", "doi"}


def load_known(csv_path):
    """papers.csv from collect_papers.py -> {loose title: row}, to cross-check DOI and year."""
    import csv
    with open(csv_path, encoding="utf-8") as f:
        return {_loose(r["title"]): r for r in csv.DictReader(f) if r.get("title")}


def check(rec, text, beneficiary="", known_index=None):
    """(clean_record, None) or (None, reason). Anything that could be invented must be in the text."""
    if rec is None:
        return None, "not_json"
    missing = [k for k in FIELDS if k not in rec]
    if missing:
        return None, f"missing:{missing[0]}"
    source = _loose(text)
    rec = dict(rec)
    if rec["publication_type"] not in PUBLICATION_TYPES:
        return None, f"bad_publication_type:{rec['publication_type']}"
    if not isinstance(rec["title"], str) or not _in(rec["title"], source):
        return None, "title_not_in_text"
    known = (known_index or {}).get(_loose(rec["title"]))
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
    for key in ("doi", "orcid"):                  # not visible in the text -> the right answer is null
        v = rec[key]
        if v is not None and (not isinstance(v, str) or not _in(v, source)):
            rec[key] = None
    if rec["doi"] is not None and not DOI.fullmatch(rec["doi"].strip()):
        rec["doi"] = None
    for key in ("contribution_roles", "results", "quotes"):
        if not isinstance(rec[key], list):
            return None, f"{key}_not_list"
    good = []
    for q in rec["quotes"]:
        ok = isinstance(q, dict) and isinstance(q.get("quote"), str) and _in(q["quote"], source)
        if ok:
            good.append({"field": q.get("field"), "quote": q["quote"]})
        elif isinstance(q, dict) and q.get("field") in CORE:
            return None, f"quote_not_in_text:{q.get('field')}"   # a key fact rests on an invented quote
    rec["quotes"] = good                                      # descriptive quotes that fail are dropped
    if not isinstance(rec["retracted"], bool):
        return None, "bad_retracted"
    if rec["retracted"] and "retract" not in source:
        return None, "retraction_not_in_text"
    if rec["corresponding_author"] is not None and not isinstance(rec["corresponding_author"], bool):
        return None, "bad_corresponding"
    if rec["contribution_roles"] and not any(q["field"] == "contribution_roles" for q in good):
        return None, "roles_without_quote"
    if known:                                                 # OpenAlex record for this title, if any
        kdoi = (known.get("doi") or "").lower()
        if rec["doi"] and kdoi and _loose(rec["doi"]) != _loose(kdoi):
            return None, "doi_conflicts_openalex"
        # papers can be online years before their issue (A11: online 2021, issue 2024):
        # accept if OpenAlex's year is near the issue year OR the first-online year
        try:
            ky = int(known["year"]) if known.get("year") else None
            years = [int(rec["issue_year"])] if rec["issue_year"] else []
            m = re.search(r"(19|20)\d\d", str(rec.get("first_online") or ""))
            if m:
                years.append(int(m.group(0)))
            # OpenAlex gives the first publication year; an issue can come years later
            # (A11: online 2021, issue 2024) but never earlier.
            if ky and years and not any(ky - 1 <= y <= ky + 4 for y in years):
                return None, "year_conflicts_openalex"
        except (TypeError, ValueError):
            return None, "bad_year"
    return {k: rec[k] for k in FIELDS}, None


def to_example(text, rec, beneficiary):
    return {"messages": [
        {"role": "system", "content": STUDENT_PROMPT},
        {"role": "user", "content": message(text, beneficiary)},
        {"role": "assistant", "content": json.dumps(rec, ensure_ascii=False)},
    ]}
