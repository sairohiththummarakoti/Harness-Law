"""Collect open-access biomedical / drug research papers (PDF).

Search and licence filtering: Europe PMC REST API.
PDF download: NCBI's PMC Open Access dataset on AWS (s3://pmc-oa-opendata,
public, read without credentials). Europe PMC blocks PDF downloads from cloud
servers, and NCBI's old oa.fcgi service is retired.

Only articles with a CC BY or CC0 licence are kept, and a manifest records each
paper's title, journal, year, DOI and licence for attribution.

  python3 fetch_biomed_papers.py --out /tmp/biomed --count 40
  python3 fetch_biomed_papers.py --out /tmp/biomed --count 40 --dry-run   # list only

Europe PMC REST API: https://europepmc.org/RestfulWebService
"""
import argparse
import csv
import html
import json
import os
import re
import time
import urllib.parse
import urllib.request

import boto3
from botocore import UNSIGNED
from botocore.config import Config

PMC_BUCKET = "pmc-oa-opendata"
pmc_s3 = boto3.client("s3", region_name="us-east-1", config=Config(signature_version=UNSIGNED))

API = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
UA = {"User-Agent": "harness-law-document-pipeline/1.0 (research test dataset)"}
ALLOWED_LICENSES = {"cc by", "cc0"}

DEFAULT_QUERY = (
    '("drug discovery" OR "medicinal chemistry" OR "pharmacokinetics" OR "drug design" '
    'OR "structure-activity relationship" OR "clinical pharmacology") '
    'AND OPEN_ACCESS:y AND HAS_PDF:y AND PUB_YEAR:[2018 TO 2026]'
)

p = argparse.ArgumentParser()
p.add_argument("--out", default="biomed_papers")
p.add_argument("--count", type=int, default=40)
p.add_argument("--query", default=DEFAULT_QUERY)
p.add_argument("--max-mb", type=float, default=6.0, help="skip PDFs larger than this")
p.add_argument("--dry-run", action="store_true")
a = p.parse_args()


def get(url, tries=3):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  retry after error: {e}")
            time.sleep(3 * (i + 1))


def search(cursor):
    q = urllib.parse.urlencode({"query": a.query, "format": "json", "resultType": "core",
                                "pageSize": 100, "cursorMark": cursor})
    return json.loads(get(f"{API}?{q}"))


def download_pdf(pmcid):
    """Latest version of the article PDF from the PMC Open Access dataset, or None."""
    resp = pmc_s3.list_objects_v2(Bucket=PMC_BUCKET, Prefix=f"{pmcid}.", Delimiter="/")
    versions = sorted((p["Prefix"] for p in resp.get("CommonPrefixes", [])),
                      key=lambda p: int(p.rstrip("/").rsplit(".", 1)[-1]))
    if not versions:
        return None
    folder = versions[-1]                      # e.g. PMC13516397.1/
    key = f"{folder}{folder.rstrip('/')}.pdf"  # e.g. PMC13516397.1/PMC13516397.1.pdf
    try:
        head = pmc_s3.head_object(Bucket=PMC_BUCKET, Key=key)
    except Exception:
        return None
    if head["ContentLength"] > a.max_mb * 1024 * 1024:
        return None
    data = pmc_s3.get_object(Bucket=PMC_BUCKET, Key=key)["Body"].read()
    return data if data[:5] == b"%PDF-" else None


def clean(text):
    return re.sub(r"<[^>]+>", "", html.unescape(text or "")).strip()


def safe_name(r):
    title = re.sub(r"[^A-Za-z0-9]+", "_", clean(r.get("title", "paper"))).strip("_")[:60]
    return f"{r.get('pmcid', r.get('id'))}_{title}.pdf"


os.makedirs(a.out, exist_ok=True)
manifest, cursor, seen = [], "*", 0
while len(manifest) < a.count:
    page = search(cursor)
    results = page.get("resultList", {}).get("result", [])
    if seen == 0:
        print(f"{page.get('hitCount', '?')} matching articles")
    if not results:
        break
    for r in results:
        seen += 1
        lic = (r.get("license") or "").lower().replace("-", " ").strip()
        if lic not in ALLOWED_LICENSES or not r.get("pmcid"):
            continue
        name = safe_name(r)
        row = {"file": name, "pmcid": r["pmcid"], "title": clean(r.get("title")),
               "journal": (r.get("journalInfo") or {}).get("journal", {}).get("title", ""),
               "year": r.get("pubYear", ""), "doi": r.get("doi", ""), "license": lic}
        if a.dry_run:
            print(f"  {row['pmcid']}  {lic:6s}  {row['year']}  {row['title'][:80]}")
            manifest.append(row)
        else:
            data = download_pdf(r["pmcid"])
            if data is None:
                continue
            with open(os.path.join(a.out, name), "wb") as f:
                f.write(data)
            row["size_kb"] = len(data) // 1024
            manifest.append(row)
            print(f"  [{len(manifest)}/{a.count}] {row['pmcid']} {lic} {row['size_kb']} KB  {row['title'][:60]}")
        if len(manifest) >= a.count:
            break
    next_cursor = page.get("nextCursorMark")
    if not next_cursor or next_cursor == cursor:
        break
    cursor = next_cursor

path = os.path.join(a.out, "manifest.csv")
with open(path, "w", newline="", encoding="utf-8") as f:
    fields = ["file", "pmcid", "title", "journal", "year", "doi", "license", "size_kb"]
    w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
    w.writeheader()
    w.writerows(manifest)
print(f"{len(manifest)} papers; looked at {seen} results; manifest: {path}")
