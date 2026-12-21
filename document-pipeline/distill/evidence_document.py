"""Harness document for ANY EB-1A evidence folder: each document is sorted to the criterion it supports,
and the PDF gets one section per criterion found, with its own heading.

    document --> is it a scholarly article by the applicant?  (Harness model, article record + checks)
             --> otherwise: classify + extract                 (Bedrock model, generic record + checks)
    records  --> sections in regulation order (i)..(x), supporting documents, documents not relied upon

Every fact in the PDF is tied to a verbatim quote from the document; the legal text (criterion headings and
standards) is fixed template text, never generated. Each page says DRAFT for attorney review.
"""
import json
import os
import re

from article import _loose
import harness_document as hd

# 8 C.F.R. § 204.5(h)(3)(i)-(x), in regulation order. Wording: [attorney to confirm].
CRITERIA = {
    "awards": ("i", "Prizes or awards for excellence",
               "Documentation of the beneficiary's receipt of lesser nationally or internationally recognized prizes or "
               "awards for excellence in the field of endeavor."),
    "membership": ("ii", "Membership in associations requiring outstanding achievements",
                   "Documentation of the beneficiary's membership in associations in the field which require outstanding "
                   "achievements of their members, as judged by recognized national or international experts."),
    "published_material": ("iii", "Published material about the beneficiary",
                           "Published material about the beneficiary in professional or major trade publications or other "
                           "major media, relating to the beneficiary's work in the field."),
    "judging": ("iv", "Judging the work of others",
                "Evidence of the beneficiary's participation, either individually or on a panel, as a judge of the work "
                "of others in the same or an allied field."),
    "original_contribution": ("v", "Original contributions of major significance",
                              "Evidence of the beneficiary's original scientific, scholarly, artistic, athletic, or "
                              "business-related contributions of major significance in the field."),
    "scholarly_articles": ("vi", "Authorship of scholarly articles",
                           "Evidence of the beneficiary's authorship of scholarly articles in the field, in professional "
                           "or major trade publications or other major media."),
    "exhibitions": ("vii", "Display of work at exhibitions or showcases",
                    "Evidence of the display of the beneficiary's work in the field at artistic exhibitions or showcases."),
    "leading_role": ("viii", "Leading or critical role",
                     "Evidence that the beneficiary has performed in a leading or critical role for organizations or "
                     "establishments that have a distinguished reputation."),
    "high_remuneration": ("ix", "High salary or remuneration",
                          "Evidence that the beneficiary has commanded a high salary or other significantly high "
                          "remuneration for services, in relation to others in the field."),
    "commercial_success": ("x", "Commercial success in the performing arts",
                           "Evidence of commercial successes in the performing arts, as shown by box office receipts or "
                           "record, cassette, compact disk, or video sales."),
}
OTHER = {"supporting": "Supporting document (identity, education, CV, translation)", "none": "Not EB-1A evidence"}
KINDS = list(CRITERIA) + list(OTHER)
ARTICLE_TYPES = {"journal_article", "conference_paper", "book_chapter", "book", "preprint", "editorial"}

CLASSIFY_PROMPT = """You sort evidence for an EB-1A (US extraordinary ability) petition.
You get the first pages of ONE uploaded document and the applicant's name. Return JSON only:
{"criterion": one of """ + ", ".join(KINDS) + """,
 "document_type": short description, e.g. "award certificate", "press article", "reviewer invitation",
                  "membership letter", "recommendation letter", "employment letter", "salary statement", "CV",
 "title": the document's title, or the name of the award / article / organization, as printed,
 "issuer": the organization, publication or person that issued or published it, as printed, or null,
 "date": the date as printed, or null,
 "beneficiary_named": true if the applicant's name appears in the document (false if no applicant is given),
 "facts": up to 8 items {"fact": one short factual statement, "quote": exact text copied from the document},
 "summary": 2-3 neutral sentences using ONLY what the document says}
Rules:
- Use only the document. No outside knowledge, no opinions on strength, no legal conclusions.
- Every quote must be copied character for character from the document. Do not invent numbers or names.
- A research paper written by the applicant -> scholarly_articles. Material ABOUT the applicant's work -> published_material.
- Requests to review papers, judge competitions or serve on a program committee -> judging.
- Recommendation or expert letters about the impact of the applicant's work -> original_contribution
  (or leading_role when the letter is mainly about the applicant's role in an organization).
- Passport, degree, CV, translation, cover letter -> supporting.
- Anything else (a textbook, a report, a manual ...) -> none, still with its title, document_type, facts and a
  summary of what the document is about."""

NUM = re.compile(r"\d+(?:\.\d+)?")


def _numbers_in(text, source):
    allowed = set(NUM.findall(source))
    return all(n in allowed for n in NUM.findall(text or ""))


def check(rec, text, beneficiary):
    """(clean_record, None) or (None, reason). Facts must rest on quotes found in the document."""
    if not isinstance(rec, dict):
        return None, "not_json"
    crit = rec.get("criterion")
    if crit not in KINDS:
        return None, f"bad_criterion:{crit}"
    source = _loose(text)
    surname = _loose(beneficiary.split()[-1]) if beneficiary.strip() else ""
    facts = []
    for f in rec.get("facts") or []:
        if not isinstance(f, dict):
            continue
        fact, quote = str(f.get("fact") or "").strip(), str(f.get("quote") or "").strip()
        if fact and quote and _loose(quote) in source and _numbers_in(fact, text):
            facts.append({"fact": fact[:300], "quote": quote[:400]})
    summary = str(rec.get("summary") or "").strip()
    if not _numbers_in(summary, text):
        summary = ""                                 # a number not in the document: drop the summary
    named = (bool(rec.get("beneficiary_named")) and surname in source) if surname else None
    title = str(rec.get("title") or "").strip()[:200]
    if title and _loose(title) not in source and crit not in OTHER:
        title = ""                                   # titles of evidence must be printed in the document
    return {"criterion": crit, "document_type": str(rec.get("document_type") or "")[:80], "title": title,
            "issuer": (str(rec["issuer"])[:150] if rec.get("issuer") and _loose(rec["issuer"]) in source else None),
            "date": (str(rec["date"])[:40] if rec.get("date") and _loose(rec["date"]) in source else None),
            "beneficiary_named": named, "facts": facts[:8], "summary": summary[:900]}, None


def classify(ask, text, beneficiary):
    """ask(message) -> (raw, usage). Returns (record, None) or (None, reason)."""
    import labels
    raw, _ = ask(f"Applicant: {beneficiary or 'not given'}\n\nDocument:\n{text}")
    return check(labels.parse(raw), text, beneficiary)


def article_as_document(rec, file_name):
    """An article record shown as a plain document summary (no applicant to place in its byline)."""
    venue = hd.citation(rec) if rec.get("venue") else None
    summary = " ".join(x for x in [rec.get("research_question"), rec.get("method")] if x)
    facts = [{"fact": f"Reported result: {r}", "quote": ""} for r in (rec.get("results") or [])[:3]]
    return {"criterion": "none", "document_type": (rec.get("publication_type") or "publication").replace("_", " "),
            "title": rec.get("title") or file_name, "issuer": venue, "date": str(rec.get("issue_year") or "") or None,
            "beneficiary_named": None, "facts": facts, "summary": summary,
            "quotes": [q for q in rec.get("quotes") or [] if q.get("quote")], "file_name": file_name,
            "authors": rec.get("authors") or []}


def is_article(rec):
    """A Harness-model article record that is clearly a publication by the applicant."""
    return bool(rec) and rec.get("publication_type") in ARTICLE_TYPES and bool(rec.get("authors")) \
        and rec.get("beneficiary_position") is not None


# ------------------------------------------------------------------ sections

def build(results, beneficiary):
    """results: [{"kind": "article"|"evidence"|"unread", "rec", "file_name", "doc_id", "reason"}]
    -> (sections {criterion: [items]}, others [items], supporting [items], not_used [(item, why)])
    others = documents that support no EB-1A criterion: summarized under their own titles, never dropped."""
    sections, others, supporting, not_used = {}, [], [], []
    articles = [{"rec": r["rec"], "doc_id": r["doc_id"], "file_name": r["file_name"]} for r in results if r["kind"] == "article"]
    if beneficiary:
        use, skip = hd.select(articles)
        for r in use:
            r["paras"] = r.get("paras") or hd.plain_paragraphs(r["rec"], beneficiary)
        for r, why in skip:
            if why == "retracted":                      # never presented as evidence
                not_used.append(({"title": r["rec"].get("title") or r["file_name"], "file_name": r["file_name"]}, why))
            else:
                others.append({**article_as_document(r["rec"], r["file_name"]), "note": f"not relied upon: {why}"})
        if use:
            sections["scholarly_articles"] = use
    else:                                               # nobody to find in the bylines: summarize the papers
        others += [article_as_document(r["rec"], r["file_name"]) for r in articles]
    for r in results:
        if r["kind"] == "unread":
            not_used.append(({"title": r["file_name"], "file_name": r["file_name"]}, r.get("note") or "could not be read"))
        elif r["kind"] == "evidence":
            rec, item = r["rec"], {**r["rec"], "file_name": r["file_name"]}
            if rec["criterion"] == "supporting":
                supporting.append(item)
            elif rec["criterion"] == "none" or (rec["criterion"] == "scholarly_articles" and beneficiary):
                others.append(item)                     # summarized under its own title
            elif rec["beneficiary_named"] is False:
                others.append({**item, "note": f"{beneficiary} is not named in this document"})
            else:
                sections.setdefault(rec["criterion"], []).append(item)
    order = list(CRITERIA)
    sections = dict(sorted(sections.items(), key=lambda kv: order.index(kv[0])))
    return sections, others, supporting, not_used


def title_for(sections, others, beneficiary, folder):
    """The heading follows the documents: one criterion -> that criterion; several -> EB-1A summary;
    no criterion at all -> named after the document (or the folder)."""
    who = beneficiary or folder or "Uploaded evidence"
    if len(sections) == 1 and not others:
        crit = next(iter(sections))
        return f"{CRITERIA[crit][1]} — {who}", f"Criterion {CRITERIA[crit][0]}"
    if sections:
        return f"EB-1A evidence summary — {who}", "Criteria " + ", ".join(CRITERIA[c][0] for c in sections)
    if len(others) == 1:
        t = others[0].get("title") or others[0].get("file_name") or "Document"
        return f"Document summary — {t[:90]}", others[0].get("document_type") or "Document summary"
    return f"Document summary — {folder or 'uploaded documents'}", f"{len(others)} documents"


# ------------------------------------------------------------------ PDF

def make_pdf(sections, others, supporting, not_used, name, folder, out_path):
    from fpdf import FPDF
    from fpdf.enums import XPos, YPos

    title, label = title_for(sections, others, name, folder)
    who = name or folder or "Uploaded evidence"

    class Doc(FPDF):
        def header(self):
            self.set_font(F, "", 7.5)
            self.set_text_color(110)
            self.cell(0, 5, clean(f"{who.upper()}  ·  {'FORM I-140 / EXTRAORDINARY ABILITY  ·  ' if sections else ''}{label.upper()}"),
                      new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            self.set_draw_color(200)
            self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
            self.ln(5)
            self.set_text_color(30)

        def footer(self):
            self.set_y(-13)
            self.set_font(F, "I", 7.5)
            self.set_text_color(120)
            self.cell(0, 5, f"{hd.DRAFT}   Page {self.page_no()}", align="C")

    pdf = Doc(format="A4")
    pdf.set_margins(20, 16, 20)
    pdf.set_auto_page_break(True, 20)
    fonts = next((f for f in hd.FONT_CANDIDATES if all(os.path.exists(p) for p in f)), None)
    if fonts:
        F = "Body"
        for style, path in zip(("", "B", "I"), fonts):
            pdf.add_font(F, style, path)
    else:
        F = "Helvetica"

    def clean(t):
        t = str(t or "")
        return t if fonts else t.translate(hd.ASCII).encode("latin-1", "replace").decode("latin-1")

    def h(t, size):
        pdf.set_font(F, "B", size)
        pdf.multi_cell(0, size * 0.5, clean(t), align="L", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.ln(1.5)

    def eyebrow(t):
        pdf.set_font(F, "B", 8)
        pdf.set_text_color(110)
        pdf.cell(0, 5, clean(t.upper()), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.set_text_color(30)

    def para(t, size=10, style="", align="J"):
        pdf.set_font(F, style, size)
        pdf.multi_cell(0, 5.2, clean(t), align=align, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.ln(2.5)

    # cover
    pdf.add_page()
    eyebrow("Petition statement / EB-1A" if sections else "Harness document")
    h(title.split(" — ")[0], 17)
    para(" — ".join(title.split(" — ")[1:]) or who, 12, "B")
    pdf.set_fill_color(242)
    pdf.set_font(F, "I", 9)
    pdf.multi_cell(0, 5, clean(hd.DRAFT + " Every fact below comes from the cited document; quotes are verbatim "
                               "from the uploaded file."), fill=True, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(4)
    n = sum(len(v) for v in sections.values())
    if sections:
        para(f"This draft organizes {n} exhibit{'s' if n != 1 else ''} from the uploaded evidence under "
             f"{len(sections)} of the ten criteria at 8 C.F.R. § 204.5(h)(3). The petition must show at least three. "
             "Each section below states the regulatory standard and the evidence relied upon.")
    if others and sections:
        para(f"{len(others)} other document{'s' if len(others) != 1 else ''} do{'es' if len(others) == 1 else ''} not "
             "support an EB-1A criterion as uploaded and " + ("is" if len(others) == 1 else "are") + " summarized at the end.")
    elif others:
        para(f"This document summarizes the {len(others)} uploaded document{'s' if len(others) != 1 else ''}, each under "
             "its own heading. None of them supports an EB-1A criterion as uploaded.")
    if not name:
        para("No applicant name is set in Your profile, so the documents were not checked for the applicant's name.", 9, "I")
    h("Index", 11.5)
    pdf.set_font(F, "B", 8.5)
    pdf.set_fill_color(235)
    cols = [(14, "ID"), (58, "Section"), (98, "Document")]
    for w, t in cols:
        pdf.cell(w, 6, t, fill=True)
    pdf.ln(6)
    pdf.set_font(F, "", 8.5)
    rows = []
    for crit, items in sections.items():
        for i, it in enumerate(items, 1):
            it["id"] = f"{CRITERIA[crit][0].upper()}-{i}"
            rows.append((it["id"], f"({CRITERIA[crit][0]}) {CRITERIA[crit][1]}", (it.get("rec") or it).get("title") or it.get("file_name")))
    for i, it in enumerate(others, 1):
        it["id"] = f"D-{i}"
        rows.append((it["id"], it.get("document_type") or "Document", it.get("title") or it.get("file_name")))
    for vals in rows:
        for (w, _), v in zip(cols, vals):
            v = clean(v)
            while pdf.get_string_width(v) > w - 2 and len(v) > 3:
                v = v[:-4] + "..."
            pdf.cell(w, 5.5, v)
        pdf.ln(5.5)

    def document_entry(it):
        h(f"{it['id']}  {it.get('title') or it.get('document_type') or it['file_name']}", 11.5)
        if it.get("authors"):
            para(", ".join(it["authors"]), 9.5, "I", "L")
        meta = [it.get("document_type"), it.get("issuer"), it.get("date")]
        para(" · ".join(m for m in meta if m), 9.5, "I", "L")
        if it.get("note"):
            para(f"Note: {it['note']}.", 9, "I")
        if it.get("summary"):
            para(it["summary"])
        for f in it.get("facts") or []:
            para(f"• {f['fact']}", 9.5, "", "L")
        quotes = [f["quote"] for f in it.get("facts") or [] if f.get("quote")] + [q["quote"] for q in it.get("quotes") or []]
        if quotes:
            h("Evidence locators (verbatim from the document)", 9)
            for q in quotes[:6]:
                para(f"“{q[:300]}”", 8.5)
        para(f"Source file: {it['file_name']}", 8, "I")
        pdf.ln(2)

    # one section per criterion
    for crit, items in sections.items():
        roman, heading, standard = CRITERIA[crit]
        pdf.add_page()
        eyebrow(f"Criterion ({roman}) / 8 C.F.R. § 204.5(h)(3)({roman})")
        h(heading, 15)
        h("Standard", 10.5)
        para(standard + " [Attorney to confirm wording.]", 9.5, "I")
        for it in items:
            if crit == "scholarly_articles":
                rec = it["rec"]
                h(f"{it['id']}  {rec.get('title') or ''}", 11.5)
                para(", ".join(rec.get("authors") or []), 9.5, "I", "L")
                para(hd.citation(rec), 9.5, "", "L")
                para(it["paras"]["authorship"])
                para(it["paras"]["scholarly_work"])
                quotes = [q for q in rec.get("quotes") or [] if q.get("quote")][:6]
            else:
                document_entry(it)
                continue
            if quotes:
                h("Evidence locators (verbatim from the document)", 9)
                for q in quotes:
                    para(f"“{q['quote'][:300]}”", 8.5)
            para(f"Source file: {it['file_name']}", 8, "I")
            pdf.ln(2)

    if others:
        pdf.add_page()
        eyebrow("Other documents" if sections else "Documents")
        h("Other documents" if sections else "Summary of the documents", 15)
        if sections:
            para("These documents do not support an EB-1A criterion as uploaded. Each is summarized from its own text.", 9.5, "I")
        for it in others:
            document_entry(it)

    if supporting or not_used or sections:
        pdf.add_page()
        h("Supporting documents", 12)
        if supporting:
            for it in supporting:
                para(f"• {it.get('title') or it['file_name']} ({it.get('document_type') or 'supporting'})", 9.5, "", "L")
        else:
            para("None.", 9.5)
        h("Documents not relied upon", 12)
        if not_used:
            for it, why in not_used:
                para(f"• {it.get('title') or it.get('file_name')}  ({why})", 9.5, "", "L")
        else:
            para("None.", 9.5)
    if sections:
        h("Requested findings", 12)
        found = [f"({CRITERIA[c][0]})" for c in sections]
        listed = found[0] if len(found) == 1 else ", ".join(found[:-1]) + " and " + found[-1]
        para(f"On this record, the petitioner requests findings that {who} satisfies criteri"
             f"{'on' if len(found) == 1 else 'a'} {listed} of 8 C.F.R. § 204.5(h)(3). [Attorney to review and confirm.]")
    pdf.output(str(out_path))
    return pdf.page_no(), title, label
