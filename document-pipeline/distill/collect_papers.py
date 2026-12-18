"""Collect a researcher's papers for the distillation dataset.

1. Finds the researcher in OpenAlex by ORCID and lists every work (articles, conference papers,
   chapters, ...) with DOI, venue, type, author order, open-access status and retraction flag.
2. Downloads each open-access PDF straight from the publisher (legal open-access copies only).
3. Writes papers.csv: one row per work, with what happened to it. Works that are not open
   access, or whose publisher blocks scripted downloads, are listed for manual download.

    export OPENALEX_API_KEY=...            # free: openalex.org/settings/api
    python distill/collect_papers.py --orcid 0000-0003-3777-765X --out ~/harness-papers/keshav
    python distill/collect_papers.py --candidates ~/harness-papers/candidates.csv --out ~/harness-papers/training \\
        --types article,conference-paper,book-chapter,preprint --max-downloads 40 --check-name

Run it again any time: files already downloaded are kept and not fetched again.
Needs: pip install requests
"""
import argparse
import csv
import os
import re
import sys
import time
from pathlib import Path

API = "https://api.openalex.org"
UA = "HarnessLaw-research-collector/1.0 (mailto:{mailto})"
FIELDS = ["n", "status", "file", "year", "type", "source_type", "venue", "title", "authors",
          "position", "n_authors", "doi", "is_oa", "oa_status", "license", "retracted", "cited_by",
          "pdf_url", "landing_url", "openalex_id"]


def session(mailto):
    import requests
    s = requests.Session()
    s.headers["User-Agent"] = UA.format(mailto=mailto or "unknown")
    return s


def api_get(s, path, params, key):
    params = {**params, "api_key": key} if key else params
    for attempt in range(5):
        r = s.get(f"{API}{path}", params=params, timeout=60)
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(2 ** attempt)
            continue
        r.raise_for_status()
        return r.json()
    r.raise_for_status()


def author_ids(s, orcid, key, extra=()):
    a = api_get(s, f"/authors/orcid:{orcid}", {}, key)
    print(f"OpenAlex author: {a.get('display_name')}  {a['id']}  works: {a.get('works_count')}  "
          f"(ORCID {orcid})")
    ids = [a["id"].rsplit("/", 1)[-1]] + [x for x in extra if x]
    return ids, a.get("display_name") or ""


def list_works(s, ids, key):
    works, page = [], 1
    flt = "authorships.author.id:" + "|".join(ids)
    while True:
        data = api_get(s, "/works", {"filter": flt, "per_page": 100, "page": page,
                                     "sort": "publication_year:desc"}, key)
        works += data["results"]
        if len(works) >= data["meta"]["count"] or not data["results"]:
            return works
        page += 1


def slug(text, n=60):
    return re.sub(r"[^A-Za-z0-9]+", "-", text or "untitled").strip("-")[:n].strip("-")


def row_for(i, w, ids):
    loc = w.get("primary_location") or {}
    src = loc.get("source") or {}
    oa = w.get("open_access") or {}
    best = w.get("best_oa_location") or {}
    pdfs = [best.get("pdf_url")] + [l.get("pdf_url") for l in w.get("locations") or []]
    pdf = next((u for u in pdfs if u), "")
    auths = w.get("authorships") or []
    names = [(a.get("author") or {}).get("display_name") or a.get("raw_author_name") or "" for a in auths]
    pos = next((k + 1 for k, a in enumerate(auths)
                if ((a.get("author") or {}).get("id") or "").rsplit("/", 1)[-1] in ids), "")
    doi = (w.get("doi") or "").replace("https://doi.org/", "")
    return {
        "n": i, "status": "", "file": "", "year": w.get("publication_year") or "",
        "type": w.get("type") or "", "source_type": src.get("type") or "",
        "venue": src.get("display_name") or "", "title": w.get("display_name") or w.get("title") or "",
        "authors": "; ".join(names), "position": pos, "n_authors": len(names), "doi": doi,
        "is_oa": oa.get("is_oa", False), "oa_status": oa.get("oa_status") or "",
        "license": best.get("license") or "",
        "retracted": w.get("is_retracted", False), "cited_by": w.get("cited_by_count", 0),
        "pdf_url": pdf, "landing_url": loc.get("landing_page_url") or (f"https://doi.org/{doi}" if doi else ""),
        "openalex_id": (w.get("id") or "").rsplit("/", 1)[-1],
    }


def filename(row):
    first = slug((row["authors"].split(";")[0] or "").split()[-1] if row["authors"] else "", 20)
    return f"{row['year'] or 'nd'}_{first}_{slug(row['title'])}_{row['openalex_id']}.pdf"


def download(s, url, path):
    """True if a real PDF was saved. Publisher pages that return HTML are rejected."""
    r = s.get(url, timeout=90, allow_redirects=True, headers={"Accept": "application/pdf,*/*"})
    if r.status_code != 200:
        return f"http_{r.status_code}"
    if not r.content.startswith(b"%PDF"):
        return "not_a_pdf (publisher page or block)"
    path.write_bytes(r.content)
    return None


def name_variants(name):
    """Letters-only forms of a researcher's name as bylines print it: "Ashok Kumar Das" ->
    ashokkumardas, ashokdas, akdas, adas, dasashok, dasa, ... (surname alone is too weak: Khan, Das)."""
    parts = [re.sub(r"[^a-z]", "", p) for p in name.lower().replace("-", " ").split()]
    parts = [p for p in parts if p]
    if len(parts) < 2:
        return {parts[0]} if parts else set()
    first, last, middle = parts[0], parts[-1], parts[1:-1]
    initials = "".join(p[0] for p in parts[:-1])
    return {first + last, "".join(parts), first[0] + last, initials + last,
            last + first, last + first[0], last + initials}


def surname_in_pdf(path, name):
    """True if the researcher's name (first name or initials + surname) is in the PDF text, False if
    not, None if it can't be read. OpenAlex sometimes merges different people with the same name."""
    try:
        import pymupdf
    except ImportError:
        return None
    try:
        text = " ".join(pg.get_text() for pg in pymupdf.open(path)).lower()
    except Exception:  # noqa: BLE001
        return None
    text = re.sub(r"[^a-z]", "", text)
    return any(v in text for v in name_variants(name))


def collect_one(s, args, ids, name, out):
    """List the works of one researcher, download open-access PDFs, write papers.csv."""
    (out / "pdfs").mkdir(parents=True, exist_ok=True)
    works = list_works(s, ids, args.api_key)
    rows = [row_for(i, w, ids) for i, w in enumerate(works, 1)]
    types = set(args.types.split(",")) if args.types else None
    print(f"{name}: {len(rows)} works listed")
    got = sum(1 for r in rows if (out / "pdfs" / filename(r)).exists())
    name_fails = 0
    for r in rows:
        path = out / "pdfs" / filename(r)
        if path.exists():
            r["status"], r["file"] = "downloaded", path.name
        elif types and r["type"] not in types:
            r["status"] = f"skipped: type {r['type']}"
        elif r["retracted"]:
            r["status"] = "skipped: retracted"
        elif args.list_only:
            r["status"] = "listed"
        elif not r["pdf_url"]:
            r["status"] = "manual: no open-access PDF"
        elif args.max_downloads and got >= args.max_downloads:
            r["status"] = "skipped: max downloads reached"
        elif args.check_name and got == 0 and name_fails >= 8:
            r["status"] = "skipped: profile looks like someone else (first 8 PDFs lack the name)"
        else:
            try:
                err = download(s, r["pdf_url"], path)
            except Exception as e:  # noqa: BLE001
                err = f"error {type(e).__name__}"
            if not err and args.check_name and surname_in_pdf(path, name) is False:
                (out / "not-theirs").mkdir(exist_ok=True)
                path.rename(out / "not-theirs" / path.name)
                err = "name not in PDF (moved to not-theirs/)"
                name_fails += 1
            r["status"], r["file"] = (f"manual: {err}", "") if err else ("downloaded", path.name)
            got += not err
            print(f"  [{r['n']:3d}/{len(rows)}] {r['status'][:40]:40s} {r['title'][:60]}")
            time.sleep(args.delay)

    with open(out / "papers.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    counts = {}
    for r in rows:
        k = r["status"].split(":")[0]
        counts[k] = counts.get(k, 0) + 1
    print(f"  status: {counts}  |  {out / 'pdfs'}")
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    who = ap.add_mutually_exclusive_group(required=True)
    who.add_argument("--orcid", help="one researcher, by ORCID")
    who.add_argument("--author-id", help="one researcher, by OpenAlex author ID (A...)")
    who.add_argument("--candidates", help="candidates.csv from find_researchers.py: collect them all")
    ap.add_argument("--extra-author-id", action="append", default=[],
                    help="another OpenAlex author ID for the same person (if his works are split)")
    ap.add_argument("--out", required=True, help="folder for PDFs and papers.csv (one subfolder each with --candidates)")
    ap.add_argument("--api-key", default=os.environ.get("OPENALEX_API_KEY"))
    ap.add_argument("--mailto", default=os.environ.get("OPENALEX_MAILTO", ""))
    ap.add_argument("--list-only", action="store_true", help="write papers.csv without downloading")
    ap.add_argument("--types", default="", help="only these OpenAlex types, e.g. article,conference-paper,book-chapter,preprint")
    ap.add_argument("--max-downloads", type=int, default=0, help="at most N PDFs per researcher (0 = all)")
    ap.add_argument("--check-name", action="store_true", help="move PDFs without the researcher's surname to not-theirs/")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds between downloads")
    args = ap.parse_args(argv)
    if not args.api_key:
        sys.exit("Set OPENALEX_API_KEY (free at openalex.org/settings/api) or pass --api-key.")
    out = Path(args.out).expanduser()
    s = session(args.mailto)

    if not args.candidates:
        if args.orcid:
            ids, name = author_ids(s, args.orcid, args.api_key, args.extra_author_id)
        else:
            a = api_get(s, f"/authors/{args.author_id}", {}, args.api_key)
            ids, name = [args.author_id] + args.extra_author_id, a.get("display_name", "")
        return collect_one(s, args, ids, name, out)

    with open(Path(args.candidates).expanduser(), encoding="utf-8") as f:
        people = list(csv.DictReader(f))
    out.mkdir(parents=True, exist_ok=True)
    mpath = out / "manifest.csv"
    manifest = {}
    if mpath.exists():                                  # keep researchers finished in an earlier run
        with open(mpath, encoding="utf-8") as f:
            manifest = {r["author_id"]: r for r in csv.DictReader(f)}
    for p in people:
        folder = out / slug(p["name"], 40).lower()
        rows = collect_one(s, args, [p["author_id"]], p["name"], folder)
        n = sum(r["status"] == "downloaded" for r in rows)
        if n:
            manifest[p["author_id"]] = {"case": "training-" + slug(p["name"], 30).lower(), "beneficiary": p["name"],
                                        "author_id": p["author_id"], "folder": str(folder), "pdfs": n}
        else:
            manifest.pop(p["author_id"], None)
        with open(mpath, "w", newline="", encoding="utf-8") as f:   # written after every researcher
            w = csv.DictWriter(f, fieldnames=["case", "beneficiary", "author_id", "folder", "pdfs"])
            w.writeheader()
            w.writerows(manifest.values())
    total = sum(int(m["pdfs"]) for m in manifest.values())
    print(f"\n{len(manifest)} researchers, {total} PDFs -> {mpath}")
    return list(manifest.values())


if __name__ == "__main__":
    main()
