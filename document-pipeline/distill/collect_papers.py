"""Collect a researcher's papers for the distillation dataset.

1. Finds the researcher in OpenAlex by ORCID and lists every work (articles, conference papers,
   chapters, ...) with DOI, venue, type, author order, open-access status and retraction flag.
2. Downloads each open-access PDF straight from the publisher (legal open-access copies only).
3. Writes papers.csv: one row per work, with what happened to it. Works that are not open
   access, or whose publisher blocks scripted downloads, are listed for manual download.

    export OPENALEX_API_KEY=...            # free: openalex.org/settings/api
    python distill/collect_papers.py --orcid 0000-0003-3777-765X --out ~/harness-papers/keshav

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
          "position", "n_authors", "doi", "is_oa", "oa_status", "retracted", "cited_by", "pdf_url",
          "landing_url", "openalex_id"]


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
    return ids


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


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--orcid", required=True)
    ap.add_argument("--extra-author-id", action="append", default=[],
                    help="another OpenAlex author ID for the same person (if his works are split)")
    ap.add_argument("--out", required=True, help="folder for PDFs and papers.csv")
    ap.add_argument("--api-key", default=os.environ.get("OPENALEX_API_KEY"))
    ap.add_argument("--mailto", default=os.environ.get("OPENALEX_MAILTO", ""))
    ap.add_argument("--list-only", action="store_true", help="write papers.csv without downloading")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds between downloads")
    args = ap.parse_args(argv)
    if not args.api_key:
        sys.exit("Set OPENALEX_API_KEY (free at openalex.org/settings/api) or pass --api-key.")

    out = Path(args.out).expanduser()
    (out / "pdfs").mkdir(parents=True, exist_ok=True)
    s = session(args.mailto)
    ids = author_ids(s, args.orcid, args.api_key, args.extra_author_id)
    works = list_works(s, ids, args.api_key)
    rows = [row_for(i, w, ids) for i, w in enumerate(works, 1)]
    print(f"{len(rows)} works listed")

    for r in rows:
        path = out / "pdfs" / filename(r)
        if path.exists():
            r["status"], r["file"] = "downloaded", path.name
        elif args.list_only:
            r["status"] = "listed"
        elif not r["pdf_url"]:
            r["status"] = "manual: no open-access PDF"
        else:
            try:
                err = download(s, r["pdf_url"], path)
            except Exception as e:  # noqa: BLE001
                err = f"error {type(e).__name__}"
            r["status"], r["file"] = (f"manual: {err}", "") if err else ("downloaded", path.name)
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
    by_type = {}
    for r in rows:
        by_type[r["type"] or "?"] = by_type.get(r["type"] or "?", 0) + 1
    print(f"\nStatus: {counts}\nTypes: {by_type}")
    print(f"Retracted: {sum(1 for r in rows if r['retracted'])}")
    print(f"PDFs in {out / 'pdfs'}  |  full list in {out / 'papers.csv'}")
    return rows


if __name__ == "__main__":
    main()
