"""Harness document: the authorship section (EB-1A criterion vi) as a PDF in the applicant's portal.

    python distill/harness_document.py --pairs distill/out/article-ergo/pairs.jsonl \\
        --case keshav-papers --beneficiary "Keshav Kaushik" --writer us.amazon.ergo-1.0

Steps
  1. select   (code)  journal articles that name the beneficiary and are not retracted;
                      everything else is listed under "Works not relied upon" with the reason
  2. write    (model) two short paragraphs per article from that article's record ONLY;
                      a paragraph with any number not in the record is replaced by a plain one
  3. layout   (code)  standard, index, one page per article, exclusions, requested finding;
                      legal text is fixed template text, never generated
  4. publish  (S3)    users/<owner>/harness-documents/<file>.pdf + index.json, which the portal's
                      "Harness document" page lists (owner = the uploader of the case's evidence)

Every page says DRAFT for attorney review. Needs: pip install fpdf2 boto3
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_pairs  # noqa: E402

BUCKET = "harnesslaw-prod-evidence"
CRITERION = "Authorship of scholarly articles"
REGULATION = "8 C.F.R. § 204.5(h)(3)(vi)"
DRAFT = "DRAFT prepared by Harness from uploaded evidence, for attorney review. Not legal advice."

# Fixed text (attorney-approved wording goes here; the model never writes legal standards or citations)
STANDARD = (
    f"The regulation at {REGULATION} asks for evidence of the beneficiary's authorship of scholarly "
    "articles in the field, in professional or major trade publications or other major media. "
    "This section relies on the professional-publication category. For each work below, the "
    "evidence identifies the beneficiary's byline, the publication record, and the research reported."
)
FINDING = (
    "On this record, the petitioner requests a finding that {name} has authored scholarly articles "
    f"in professional publications and that {REGULATION} is satisfied. [Attorney to review and confirm.]"
)

WRITER_PROMPT = """You draft one article page of the authorship section (EB-1A criterion vi) of a petition.
You get ONE JSON record extracted from the article. Write two short paragraphs, using ONLY facts in
the record. Do not add impact, rankings, readership, citation counts, legal standards or case law.
Do not invent any number, date, name or venue. Neutral, formal, third person ("Dr. X" or the full name).

Return JSON only: {"authorship": "...", "scholarly_work": "..."}
- authorship (60-110 words): byline and the beneficiary's position, corresponding author if stated,
  ORCID if present, publication details (venue, volume, issue, article number, year, DOI as given),
  and the contribution roles credited to the beneficiary if listed.
- scholarly_work (60-110 words): the research question, the method, and the reported results
  (keep the numbers exactly as in the record).
"""

NUM = re.compile(r"\d+(?:\.\d+)?")
# built-in PDF fonts (no TrueType font on the machine, e.g. in Lambda) only cover Latin-1
ASCII = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": " - ",
                       "\u2026": "...", "\u2022": "-", "\u00a0": " ", "\u2212": "-", "\u2010": "-", "\u2011": "-"})


# ------------------------------------------------------------------ select

def load_records(pairs_path):
    recs = []
    for line in open(Path(pairs_path).expanduser(), encoding="utf-8"):
        row = json.loads(line)
        rec = json.loads(row["messages"][-1]["content"])
        recs.append({"rec": rec, "doc_id": row["meta"].get("doc_id"), "file_name": row["meta"].get("file_name") or ""})
    return recs


def select(recs):
    use, skip = [], []
    for r in recs:
        rec = r["rec"]
        if rec.get("retracted"):
            skip.append((r, "retracted"))
        elif rec.get("publication_type") != "journal_article":
            skip.append((r, (rec.get("publication_type") or "other").replace("_", " ")))
        elif not rec.get("beneficiary_position"):
            skip.append((r, "beneficiary not found in the byline"))
        else:
            use.append(r)
    use.sort(key=lambda r: (-(r["rec"].get("issue_year") or 0), r["rec"].get("title") or ""))
    for i, r in enumerate(use, 1):
        r["id"] = f"A{i:02d}"
    return use, skip


# ------------------------------------------------------------------ write

def position_text(rec):
    n, p = len(rec.get("authors") or []), rec.get("beneficiary_position")
    if n == 1:
        return "sole author"
    words = {1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth", 6: "sixth", 7: "seventh", 8: "eighth"}
    return f"{words.get(p, f'{p}th')} of {n} authors"


def citation(rec):
    parts = [rec.get("venue") or "Venue not shown in the PDF"]
    vol = rec.get("volume")
    if vol:
        parts.append(f"{vol}({rec['issue']})" if rec.get("issue") else str(vol))
    if rec.get("article_number_or_pages"):
        parts.append(str(rec["article_number_or_pages"]))
    s = ", ".join(parts)
    if rec.get("issue_year"):
        s += f" ({rec['issue_year']})"
    if rec.get("doi"):
        s += f". DOI {rec['doi']}"
    return s


def plain_paragraphs(rec, name):
    """Fallback built by code from the record alone (used when a model paragraph fails the check)."""
    a = [f"{name} is listed as {position_text(rec)} of this article ({', '.join(rec.get('authors') or [])})."]
    if rec.get("corresponding_author"):
        a.append(f"The article designates {name} as the corresponding author.")
    if rec.get("orcid"):
        a.append(f"The byline links ORCID {rec['orcid']}.")
    a.append(f"Publication: {citation(rec)}.")
    if rec.get("first_online"):
        a.append(f"First published online: {rec['first_online']}.")
    if rec.get("contribution_roles"):
        a.append("The contribution statement credits the beneficiary with: " + ", ".join(rec["contribution_roles"]) + ".")
    w = [x for x in [rec.get("research_question"), rec.get("method")] if x]
    w += [f"Reported result: {x}" for x in (rec.get("results") or [])[:2]]
    return {"authorship": " ".join(a), "scholarly_work": " ".join(w) or "The record does not summarise the study."}


def numbers_ok(text, rec):
    """Every number in the paragraph must appear in the record (catches invented figures)."""
    allowed = set(NUM.findall(json.dumps(rec, ensure_ascii=False)))
    return all(n in allowed for n in NUM.findall(text))


def write_one(ask, r, name):
    rec = r["rec"]
    try:
        raw, _ = ask(f"Beneficiary: {name}\n\nRecord:\n{json.dumps(rec, ensure_ascii=False, indent=1)}")
        out = make_pairs.labels.parse(raw) or {}
        paras = {k: (out.get(k) or "").strip() for k in ("authorship", "scholarly_work")}
        fallback = plain_paragraphs(rec, name)
        r["paras"], r["checked"] = {}, []
        for k, v in paras.items():
            good = bool(v) and numbers_ok(v, rec)
            r["paras"][k] = v if good else fallback[k]
            r["checked"].append(k if good else f"{k}: replaced (number not in record)")
    except Exception as e:  # noqa: BLE001  (the document is still produced from the record)
        r["paras"], r["checked"] = plain_paragraphs(rec, name), [f"writer failed: {type(e).__name__}"]
    return r


# ------------------------------------------------------------------ layout

FONT_CANDIDATES = [
    ("/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
     "/System/Library/Fonts/Supplemental/Arial Italic.ttf"),
    ("/Library/Fonts/Arial.ttf", "/Library/Fonts/Arial Bold.ttf", "/Library/Fonts/Arial Italic.ttf"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
     "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf"),
]


def make_pdf(use, skip, name, out_path):
    from fpdf import FPDF
    from fpdf.enums import XPos, YPos

    class Doc(FPDF):
        def header(self):
            self.set_font(F, "", 7.5)
            self.set_text_color(110)
            self.cell(0, 5, f"{name.upper()}  ·  FORM I-140 / EXTRAORDINARY ABILITY  ·  {CRITERION.upper()}",
                      new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            self.set_draw_color(200)
            self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
            self.ln(5)
            self.set_text_color(30)

        def footer(self):
            self.set_y(-13)
            self.set_font(F, "I", 7.5)
            self.set_text_color(120)
            self.cell(0, 5, f"{DRAFT}   Page {self.page_no()}", align="C")

    pdf = Doc(format="A4")
    pdf.set_margins(20, 16, 20)
    pdf.set_auto_page_break(True, 20)
    fonts = next((f for f in FONT_CANDIDATES if all(os.path.exists(p) for p in f)), None)
    if fonts:
        F = "Body"
        pdf.add_font(F, "", fonts[0])
        pdf.add_font(F, "B", fonts[1])
        pdf.add_font(F, "I", fonts[2])
    else:
        F = "Helvetica"

    def clean(t):
        t = str(t or "")
        return t if fonts else t.translate(ASCII).encode("latin-1", "replace").decode("latin-1")

    def h1(t):
        pdf.set_font(F, "B", 17)
        pdf.multi_cell(0, 8, clean(t), align="L", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.ln(2)

    def h2(t, size=11.5):
        pdf.set_font(F, "B", size)
        pdf.multi_cell(0, 6, clean(t), align="L", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.ln(1)

    def eyebrow(t):
        pdf.set_font(F, "B", 8)
        pdf.set_text_color(110)
        pdf.cell(0, 5, clean(t.upper()), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.set_text_color(30)

    def para(t, size=10, style="", align="J"):
        pdf.set_font(F, style, size)
        pdf.multi_cell(0, 5.2, clean(t), align=align, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        pdf.ln(2.5)

    # cover / summary
    pdf.add_page()
    eyebrow("Petition statement / EB-1A")
    h1(CRITERION)
    para(name, 12, "B")
    pdf.set_fill_color(242)
    pdf.set_font(F, "I", 9)
    pdf.multi_cell(0, 5, clean(DRAFT + " Every fact below comes from the cited article; quotes are verbatim "
                               "from the uploaded PDF."), fill=True, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(4)
    first, n = sum(1 for r in use if r["rec"].get("beneficiary_position") == 1), len(use)
    solo = sum(1 for r in use if len(r["rec"].get("authors") or []) == 1)
    corr = sum(1 for r in use if r["rec"].get("corresponding_author"))
    roles = [f"the first-listed author on {first}" if first else "",
             f"the sole author on {solo}" if solo else "",
             f"the designated corresponding author on {corr}" if corr else ""]
    roles = [x for x in roles if x]
    roles_text = (f" {name} is " + (", ".join(roles[:-1]) + " and " + roles[-1] if len(roles) > 1 else roles[0]) + "."
                  if roles else "")
    para(f"The petitioner requests a finding that {name} satisfies {REGULATION}. This section relies on "
         f"{n} journal article{'s' if n != 1 else ''} from the uploaded evidence.{roles_text} "
         f"The pages that follow discuss each article individually.")

    h2("I. Governing standard")
    para(STANDARD)

    h2("II. Index of the article exhibits")
    pdf.set_font(F, "B", 8.5)
    cols = [(12, "ID"), (58, "Venue"), (12, "Year"), (34, "Author position"), (54, "Roles credited")]
    pdf.set_fill_color(235)
    for w, t in cols:
        pdf.cell(w, 6, t, border=0, fill=True)
    pdf.ln(6)
    pdf.set_font(F, "", 8.5)
    for r in use:
        rec = r["rec"]
        roles = ", ".join(rec.get("contribution_roles") or []) or "not stated"
        n_auth = len(rec.get("authors") or [])
        pos = "sole" if n_auth == 1 else f"{rec.get('beneficiary_position')} of {n_auth}"
        vals = [r["id"], rec.get("venue") or "not shown in PDF", str(rec.get("issue_year") or ""),
                pos + (", corresp." if rec.get("corresponding_author") else ""), roles]
        for (w, _), v in zip(cols, vals):
            v = clean(v)
            while pdf.get_string_width(v) > w - 2 and len(v) > 3:      # fit the column
                v = v[:-2].rstrip() + "…" if fonts else v[:-4] + "..."
            pdf.cell(w, 5.5, v)
        pdf.ln(5.5)
    pdf.ln(3)

    # one page per article
    for r in use:
        rec = r["rec"]
        pdf.add_page()
        eyebrow(f"III. Article evidence / {r['id']}")
        h2(rec.get("title") or "", 13)
        para(", ".join(rec.get("authors") or []), 9.5, "I", "L")
        para(citation(rec), 9.5, "", "L")
        h2("Authorship", 10.5)
        para(r["paras"]["authorship"])
        h2("The scholarly work", 10.5)
        para(r["paras"]["scholarly_work"])
        if rec.get("data_statement"):
            para(f"Data statement: {rec['data_statement']}", 9)
        quotes = [q for q in rec.get("quotes") or [] if q.get("quote")]
        if quotes:
            h2("Evidence locators (verbatim from the article)", 9.5)
            for q in quotes[:8]:
                para(f"{(q.get('field') or '').replace('_', ' ')}: “{q['quote'][:300]}”", 8.5)
        para(f"Source file: {r['file_name']}", 8, "I")

    # exclusions + finding
    pdf.add_page()
    h2("IV. Works not relied upon")
    if skip:
        for r, why in skip:
            para(f"• {r['rec'].get('title') or r['file_name']}  ({why})", 9.5)
    else:
        para("None.")
    para("Only journal articles that name the beneficiary in the byline are relied upon in this section. "
         "Conference papers, chapters and preprints may support other parts of the petition.", 9.5)
    h2("V. Requested finding")
    para(FINDING.format(name=name))
    pdf.output(str(out_path))
    return pdf.page_no()


# ------------------------------------------------------------------ publish

def owner_for_case(case, bucket=BUCKET):
    s3, keys = make_pairs.s3_chunk_files(case=case, bucket=bucket)
    if not keys:
        sys.exit(f"No processed evidence found for case '{case}'.")
    first = s3.get_object(Bucket=bucket, Key=keys[0])["Body"].read().decode("utf-8").splitlines()[0]
    return json.loads(first)["user_id"]


def publish(pdf_path, owner, entry, bucket=BUCKET, s3=None):
    if s3 is None:
        import boto3
        s3 = boto3.client("s3", region_name="us-east-2")
    prefix = f"users/{owner}/harness-documents"
    s3.upload_file(str(pdf_path), bucket, f"{prefix}/{entry['file']}",
                   ExtraArgs={"ContentType": "application/pdf", "Tagging": "harness-generated=true"})
    try:
        index = json.loads(s3.get_object(Bucket=bucket, Key=f"{prefix}/index.json")["Body"].read())
    except Exception:  # noqa: BLE001  (first document for this user)
        index = {"documents": []}
    index["documents"] = [entry] + [d for d in index.get("documents", []) if d.get("file") != entry["file"]]
    s3.put_object(Bucket=bucket, Key=f"{prefix}/index.json", Body=json.dumps(index, indent=1).encode(),
                  ContentType="application/json", Tagging="harness-generated=true")
    return f"s3://{bucket}/{prefix}/{entry['file']}"


def main(argv=None, ask=None, s3=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pairs", required=True, help="pairs.jsonl from make_pairs.py label --task article")
    ap.add_argument("--beneficiary", required=True)
    ap.add_argument("--case", help="portal folder of the evidence: the PDF goes to that uploader's portal")
    ap.add_argument("--owner", help="owner hash instead of --case")
    ap.add_argument("--writer", default="us.amazon.ergo-1.0", help="Bedrock model that writes the paragraphs")
    ap.add_argument("--max-tokens", type=int, default=8000)
    ap.add_argument("--out", default="distill/out/harness-documents")
    ap.add_argument("--no-upload", action="store_true", help="only write the PDF locally")
    args = ap.parse_args(argv)

    use, skip = select(load_records(args.pairs))
    print(f"{len(use)} journal articles relied upon, {len(skip)} works listed as not relied upon")
    if not use:
        sys.exit("No qualifying journal articles in these records.")
    if ask is None:
        ask = make_pairs.bedrock_teacher(args.writer, make_pairs.REGION, args.max_tokens, WRITER_PROMPT)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda r: write_one(ask, r, args.beneficiary), use))
    for r in use:
        print(f"  {r['id']}  {(r['rec'].get('title') or '')[:60]:60s}  {'; '.join(r['checked'])}")

    stamp = dt.datetime.now(dt.timezone.utc)
    slug = re.sub(r"[^a-z0-9]+", "-", args.beneficiary.lower()).strip("-")[:40]
    file = f"authorship-{slug}-{stamp:%Y%m%d-%H%M%S}.pdf"
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    pages = make_pdf(use, skip, args.beneficiary, out / file)
    print(f"PDF: {out / file}  ({pages} pages)")
    if args.no_upload:
        return out / file
    owner = args.owner or owner_for_case(args.case)
    entry = {"file": file, "title": f"{CRITERION} — {args.beneficiary}", "criterion": "Criterion vi · authorship",
             "createdAt": stamp.isoformat(timespec="seconds").replace("+00:00", "Z"), "papers": len(use), "pages": pages}
    where = publish(out / file, owner, entry, s3=s3)
    print(f"Published: {where}\nOpen the portal -> Harness document")
    return out / file


if __name__ == "__main__":
    main()
