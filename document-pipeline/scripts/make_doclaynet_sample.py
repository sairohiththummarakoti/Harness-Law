"""Fetch a small DocLayNet sample page-by-page via the Hugging Face rows API and save PDFs.
Low memory: never downloads dataset files, only the individual page images it needs.

  python3 make_doclaynet_sample.py --out /tmp/doclaynet_sample

Creates:
  <out>/multi/<category>_<n>pages.pdf   pages of one category combined (tests chunking)
  <out>/single/<category>_<i>.pdf       single pages (variety)
DocLayNet pages are images, so these PDFs exercise the OCR path.
"""
import argparse, collections, io, json, os, time, urllib.parse, urllib.request
from PIL import Image

p = argparse.ArgumentParser()
p.add_argument("--dataset", default="docling-project/DocLayNet-v1.1")
p.add_argument("--config", default="default")
p.add_argument("--split", default="test")
p.add_argument("--out", default="doclaynet_sample")
p.add_argument("--pages-per-doc", type=int, default=6)
p.add_argument("--singles", type=int, default=12)
p.add_argument("--windows", type=int, default=24, help="spread-out places in the split to sample from")
p.add_argument("--singles-per-cat", type=int, default=2)
a = p.parse_args()

API = "https://datasets-server.huggingface.co/rows"
UA = {"User-Agent": "doclaynet-sampler/1.0"}


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  retry {i+1} after error: {e}")
            time.sleep(3 * (i + 1))


def rows(offset, length=100):
    q = urllib.parse.urlencode({"dataset": a.dataset, "config": a.config, "split": a.split,
                                "offset": offset, "length": length})
    return json.loads(get(f"{API}?{q}"))["rows"]


def split_size():
    q = urllib.parse.urlencode({"dataset": a.dataset})
    info = json.loads(get(f"https://datasets-server.huggingface.co/size?{q}"))
    for sp in info["size"]["splits"]:
        if sp["config"] == a.config and sp["split"] == a.split:
            return sp["num_rows"]
    raise SystemExit("split not found")


def image_url(row):
    for v in row.values():
        if isinstance(v, dict) and isinstance(v.get("src"), str):
            return v["src"]
    return None


def category(row):
    for k in ("doc_category", "category"):
        if isinstance(row.get(k), str):
            return row[k]
    meta = row.get("metadata")
    if isinstance(meta, dict) and isinstance(meta.get("doc_category"), str):
        return meta["doc_category"]
    return "unknown"


os.makedirs(f"{a.out}/multi", exist_ok=True)
os.makedirs(f"{a.out}/single", exist_ok=True)
groups = collections.defaultdict(list)
single_count = collections.Counter()
singles = seen = 0
total = split_size()
starts = [int(i * (total - 100) / max(a.windows - 1, 1)) for i in range(a.windows)]
print(f"{total} rows in split; sampling {len(starts)} windows")
for wi, offset in enumerate(starts):
    batch = rows(offset, 20)
    if wi == 0:
        print("Columns:", list(batch[0]["row"].keys()))
    for item in batch:
        row = item["row"]
        seen += 1
        cat = category(row).replace(" ", "_").lower()
        need_group = len(groups[cat]) < a.pages_per_doc
        need_single = not need_group and single_count[cat] < a.singles_per_cat and singles < a.singles
        if not (need_group or need_single):
            continue
        url = image_url(row)
        if not url:
            continue
        img = Image.open(io.BytesIO(get(url))).convert("RGB")
        if need_group:
            groups[cat].append(img)
            print(f"  {cat}: {len(groups[cat])}/{a.pages_per_doc}")
        else:
            img.save(f"{a.out}/single/{cat}_{single_count[cat]:02d}.pdf", "PDF", resolution=150)
            single_count[cat] += 1
            singles += 1
            print(f"  single {singles}/{a.singles} ({cat})")

for cat, pages in groups.items():
    if pages:
        path = f"{a.out}/multi/{cat}_{len(pages)}pages.pdf"
        pages[0].save(path, "PDF", resolution=150, save_all=True, append_images=pages[1:])
        print("saved", path)
print(f"saved {singles} single pages; looked at {seen} rows")
