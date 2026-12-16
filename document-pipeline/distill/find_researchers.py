"""Find researchers with many open-access papers in fields like the applicant's.

For each topic query, OpenAlex counts open-access works per author; authors who come up with
enough OA papers (and not an absurd total, which usually means a merged profile) are kept.

    export OPENALEX_API_KEY=...
    python distill/find_researchers.py --out ~/harness-papers/candidates.csv
    python distill/find_researchers.py --query "intrusion detection" --query "IoT security" --top 25

candidates.csv columns: author_id, name, orcid, works_count, oa_hits, topics, institution, country.
Review it, delete rows you don't want, then pass it to collect_papers.py --candidates.
"""
import argparse
import csv
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect_papers as cp  # noqa: E402

QUERIES = [
    "intrusion detection", "IoT security", "blockchain", "digital forensics", "malware detection",
    "phishing detection", "network security machine learning", "federated learning privacy",
    "deep learning healthcare", "cloud security", "explainable artificial intelligence",
    "wireless sensor network", "smart grid security", "fake news detection", "edge computing",
]
SKIP = {"A5017964817"}   # Keshav Kaushik: his papers are the test set, not training data


def top_authors(s, key, query, years, per_query):
    flt = f"title_and_abstract.search:{query},is_oa:true,publication_year:{years}"
    data = cp.api_get(s, "/works", {"filter": flt, "group_by": "authorships.author.id",
                                    "per_page": per_query}, key)
    return [(g["key"].rsplit("/", 1)[-1], g.get("key_display_name") or "", g["count"])
            for g in data.get("group_by", []) if g.get("key") and g["key"] != "unknown"]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--query", action="append", help="topic query (repeatable); default: a security/IoT/ML list")
    ap.add_argument("--years", default="2018-2026")
    ap.add_argument("--min-oa", type=int, default=15, help="min OA works matching the queries")
    ap.add_argument("--max-works", type=int, default=700, help="skip profiles above this (often merged people)")
    ap.add_argument("--top", type=int, default=30, help="how many researchers to keep")
    ap.add_argument("--per-query", type=int, default=100, help="authors fetched per query")
    ap.add_argument("--out", required=True)
    ap.add_argument("--api-key", default=os.environ.get("OPENALEX_API_KEY"))
    ap.add_argument("--mailto", default=os.environ.get("OPENALEX_MAILTO", ""))
    args = ap.parse_args(argv)
    if not args.api_key:
        sys.exit("Set OPENALEX_API_KEY (free at openalex.org/settings/api).")
    s = cp.session(args.mailto)

    hits, topics = {}, {}
    for q in args.query or QUERIES:
        found = top_authors(s, args.api_key, q, args.years, args.per_query)
        print(f"{q:40s} {len(found)} authors")
        for aid, name, n in found:
            hits[aid] = hits.get(aid, 0) + n
            topics.setdefault(aid, []).append(q)

    ranked = sorted((a for a in hits if a not in SKIP and hits[a] >= args.min_oa), key=lambda a: -hits[a])
    rows = []
    for aid in ranked:
        a = cp.api_get(s, f"/authors/{aid}", {}, args.api_key)
        works = a.get("works_count") or 0
        if works > args.max_works:
            continue
        inst = (a.get("last_known_institutions") or [{}])
        inst = inst[0] if inst else {}
        rows.append({"author_id": aid, "name": a.get("display_name") or "",
                     "orcid": (a.get("orcid") or "").replace("https://orcid.org/", ""),
                     "works_count": works, "oa_hits": hits[aid], "topics": "; ".join(topics[aid][:4]),
                     "institution": inst.get("display_name") or "", "country": inst.get("country_code") or ""})
        if len(rows) >= args.top:
            break

    out = Path(args.out).expanduser()
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]) if rows else ["author_id"])
        w.writeheader()
        w.writerows(rows)
    for r in rows:
        print(f"  {r['oa_hits']:4d} OA  {r['works_count']:4d} works  {r['name'][:28]:28s} {r['country']:3s} {r['institution'][:40]}")
    print(f"\n{len(rows)} researchers -> {out}")
    return rows


if __name__ == "__main__":
    main()
