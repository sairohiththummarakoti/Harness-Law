"""Training data for Harness model v2: one model for the whole Harness document, no Ergo or Qwen 235B at runtime.

Three tasks, all in the chat format of the v1 data (system = the same prompt the worker uses at runtime):
  article   one paper -> article record                    (v1 data, distill/out/train-ergo/data/, unchanged)
  write     article record -> two paragraphs                (teacher writes from v1 records; numbers checked)
  classify  any document -> EB-1A criterion + quoted facts  (real public papers + synthetic documents of every
                                                              other kind, labelled by the teacher and checked)

Only public papers and synthetic (fictional) documents are used: never client evidence.

    python distill/make_v2_data.py write    --data distill/out/train-ergo/data
    python distill/make_v2_data.py synth    --per-kind 50
    python distill/make_v2_data.py classify --data distill/out/train-ergo/data --papers 300
    python distill/make_v2_data.py build    --data distill/out/train-ergo/data
Outputs: distill/out/v2/ (write.jsonl, synth.jsonl, classify.jsonl, rejected.jsonl, data/{train,valid,test}.jsonl)
"""
import argparse
import collections
import json
import random
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import evidence_document as ed  # noqa: E402
import harness_document as hd  # noqa: E402
import labels  # noqa: E402
import make_pairs  # noqa: E402

OUT = Path(__file__).resolve().parent / "out" / "v2"
TEACHER = "us.amazon.ergo-1.0"
GENERATOR = "qwen.qwen3-235b-a22b-2507-v1:0"

# kind -> document types the generator writes (fictional people and organizations)
KINDS = {
    "awards": ["award certificate", "best paper award letter", "prize announcement press release", "fellowship award letter"],
    "membership": ["letter of election as Fellow of a professional society that requires outstanding achievements",
                   "membership acceptance letter from an academy that admits members by peer nomination"],
    "published_material": ["newspaper article about the researcher's work", "magazine profile of the researcher",
                           "trade publication interview with the researcher"],
    "judging": ["invitation to review a manuscript for a journal", "program committee member invitation for a conference",
                "thesis examiner appointment letter", "letter confirming service as a judge of a national competition"],
    "original_contribution": ["expert recommendation letter describing the impact of the researcher's work",
                              "letter from a company describing adoption of the researcher's method",
                              "patent licensing confirmation letter"],
    "exhibitions": ["gallery exhibition catalog entry for the artist", "letter confirming selection for an art showcase"],
    "leading_role": ["employment verification letter describing the person's critical leadership role",
                     "board resolution appointing the person as head of a research division"],
    "high_remuneration": ["salary certificate from an employer", "compensation summary letter comparing pay to industry surveys"],
    "commercial_success": ["box office report for a film the person starred in", "music sales certification letter"],
    "supporting": ["curriculum vitae", "degree certificate", "certified translation cover letter", "cover letter to an attorney"],
    "none": ["chapter excerpt from an organic chemistry textbook", "electricity utility invoice", "product user manual excerpt",
             "minutes of a residents' association meeting", "cooking recipe article", "software release notes"],
}
FIRST = ["Ananya", "Rahul", "Priya", "Arjun", "Mei", "Wei", "Sofia", "Lucas", "Amara", "Kwame", "Fatima", "Omar", "Elena",
         "Mateo", "Yuki", "Hiroshi", "Ingrid", "Lars", "Chloe", "Daniel", "Aisha", "Ravi", "Nadia", "Tomasz"]
LAST = ["Sharma", "Iyer", "Banerjee", "Chen", "Wang", "Rossi", "Silva", "Okafor", "Mensah", "Haddad", "Petrova", "Garcia",
        "Tanaka", "Sato", "Nilsen", "Dubois", "Cohen", "Khan", "Reddy", "Nowak", "Kowalski", "Fischer", "Novak", "Mehta"]
FIELDS = ["cybersecurity", "machine learning", "materials science", "biomedical engineering", "computational biology",
          "renewable energy", "robotics", "economics", "civil engineering", "neuroscience", "photography", "film acting",
          "music production", "data science", "chemistry", "public health"]
GEN_PROMPT = """You write realistic sample documents for testing an immigration-evidence system. Everything is fictional:
invent people, organizations, dates and numbers; never use real people or real organizations' letterheads.
Write ONLY the document text (plain text, as it would appear after PDF-to-text conversion), 200-600 words."""

lock = threading.Lock()


def append(path, rows):
    with lock, open(path, "a", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def read(path):
    p = Path(path)
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()] if p.exists() else []


def article_rows(data_dir):
    """{split: [(beneficiary, paper text, record)]} from the v1 article data."""
    out = {}
    for split in ("train", "valid", "test"):
        rows = []
        for r in read(Path(data_dir) / f"{split}.jsonl"):
            user = r["messages"][1]["content"]
            m = re.match(r"Beneficiary: (.*)\n\n", user)
            rows.append((m.group(1) if m else "", user[m.end():] if m else user, json.loads(r["messages"][-1]["content"])))
        out[split] = rows
    return out


def run(items, fn, workers):
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(fn, it) for it in items]
        for f in as_completed(futures):
            done += 1
            if done % 25 == 0:
                print(f"  {done}/{len(items)}")
            f.result()


# ------------------------------------------------------------------ write

def writer_message(beneficiary, rec):
    return f"Beneficiary: {beneficiary}\n\nRecord:\n{json.dumps(rec, ensure_ascii=False, indent=1)}"


def check_paragraphs(out, rec):
    if not isinstance(out, dict):
        return None, "not_json"
    paras = {k: str(out.get(k) or "").strip() for k in ("authorship", "scholarly_work")}
    for k, v in paras.items():
        if not 150 <= len(v) <= 1200:
            return None, f"length:{k}"
        if not hd.numbers_ok(v, rec):
            return None, f"number_not_in_record:{k}"
    return paras, None


def cmd_write(args, ask=None):
    OUT.mkdir(parents=True, exist_ok=True)
    ask = ask or make_pairs.bedrock_teacher(args.teacher, make_pairs.REGION, 8000, hd.WRITER_PROMPT)
    done = {(r["split"], r["index"]) for r in read(OUT / "write.jsonl")}
    items = [(s, i, b, rec) for s, rows in article_rows(args.data).items() for i, (b, _, rec) in enumerate(rows)
             if (s, i) not in done and b][: args.limit or None]
    print(f"write: {len(items)} records to the teacher")

    def one(it):
        split, i, b, rec = it
        msg = writer_message(b, rec)
        try:
            raw, _ = ask(msg)
            paras, why = check_paragraphs(labels.parse(raw), rec)
        except Exception as e:  # noqa: BLE001
            paras, why = None, type(e).__name__
        if paras:
            append(OUT / "write.jsonl", [{"split": split, "index": i, "task": "write", "messages": [
                {"role": "system", "content": hd.WRITER_PROMPT}, {"role": "user", "content": msg},
                {"role": "assistant", "content": json.dumps(paras, ensure_ascii=False)}]}])
        else:
            append(OUT / "rejected.jsonl", [{"task": "write", "split": split, "index": i, "reason": why}])
    run(items, one, args.workers)


# ------------------------------------------------------------------ synthetic documents

def synth_plan(per_kind, seed=7):
    rnd, plan = random.Random(seed), []
    for kind, types in KINDS.items():
        n = per_kind if kind != "none" else int(per_kind * 1.5)
        for j in range(n):
            name = f"{rnd.choice(FIRST)} {rnd.choice(LAST)}"
            other = f"{rnd.choice(FIRST)} {rnd.choice(LAST)}"
            named = kind in ("none",) or rnd.random() > 0.15          # ~15% are about someone else
            plan.append({"id": f"{kind}-{j:03d}", "kind": kind, "type": rnd.choice(types), "field": rnd.choice(FIELDS),
                         "applicant": name, "subject": name if named else other, "named": named or kind == "none"})
    return plan


def cmd_synth(args, gen=None):
    OUT.mkdir(parents=True, exist_ok=True)
    gen = gen or make_pairs.bedrock_teacher(args.generator, make_pairs.REGION, 1500, GEN_PROMPT)
    done = {r["id"] for r in read(OUT / "synth.jsonl")}
    items = [p for p in synth_plan(args.per_kind) if p["id"] not in done][: args.limit or None]
    print(f"synth: {len(items)} documents to generate")

    def one(p):
        about = (f"about {p['subject']}, who works in {p['field']}" if p["kind"] != "none"
                 else "with no connection to any person's career achievements")
        try:
            text, _ = gen(f"Write a {p['type']} {about}. Include concrete dates, names of (fictional) organizations "
                          "and numbers where such a document would have them.")
        except Exception as e:  # noqa: BLE001
            append(OUT / "rejected.jsonl", [{"task": "synth", "id": p["id"], "reason": type(e).__name__}])
            return
        if len(text.strip()) > 300:
            append(OUT / "synth.jsonl", [{**p, "text": text.strip()[:9000]}])
    run(items, one, args.workers)


# ------------------------------------------------------------------ classify labels

def cmd_classify(args, ask=None):
    """Teacher labels with the runtime CLASSIFY_PROMPT; kept only when checked and when it agrees with what the
    document is (synthetic: the kind it was written as; real papers: scholarly_articles)."""
    OUT.mkdir(parents=True, exist_ok=True)
    ask = ask or make_pairs.bedrock_teacher(args.teacher, make_pairs.REGION, 8000, ed.CLASSIFY_PROMPT)
    done = {r["id"] for r in read(OUT / "classify.jsonl")} | {r.get("id") for r in read(OUT / "rejected.jsonl")}
    items = []
    for d in read(OUT / "synth.jsonl"):
        items.append({"id": d["id"], "split": None, "text": d["text"], "applicant": d["applicant"],
                      "expect": d["kind"], "named": d["named"]})
    rnd = random.Random(7)
    for split, rows in article_rows(args.data).items():
        k = {"train": args.papers, "valid": args.papers // 8, "test": args.papers // 8}[split]
        for i, (b, text, rec) in enumerate(rnd.sample(rows, min(k, len(rows)))):
            if b and rec.get("beneficiary_position"):
                items.append({"id": f"paper-{split}-{i}", "split": split, "text": text, "applicant": b,
                              "expect": "scholarly_articles", "named": True})
    items = [it for it in items if it["id"] not in done][: args.limit or None]
    print(f"classify: {len(items)} documents to label")

    def one(it):
        try:
            rec, why = ed.classify(ask, it["text"], it["applicant"])
        except Exception as e:  # noqa: BLE001
            rec, why = None, type(e).__name__
        if rec and rec["criterion"] != it["expect"]:
            rec, why = None, f"disagrees:{rec['criterion']}!={it['expect']}"
        if rec and it["expect"] not in ("none", "supporting") and rec["beneficiary_named"] != it["named"]:
            rec, why = None, "named_mismatch"
        if rec and it["expect"] not in ("none", "supporting") and it["named"] and not rec["facts"]:
            rec, why = None, "no_grounded_facts"
        if not rec:
            append(OUT / "rejected.jsonl", [{"task": "classify", "id": it["id"], "reason": why}])
            return
        append(OUT / "classify.jsonl", [{"id": it["id"], "split": it["split"], "task": "classify", "messages": [
            {"role": "system", "content": ed.CLASSIFY_PROMPT},
            {"role": "user", "content": f"Applicant: {it['applicant']}\n\nDocument:\n{it['text']}"},
            {"role": "assistant", "content": json.dumps(rec, ensure_ascii=False)}]}])
    run(items, one, args.workers)


# ------------------------------------------------------------------ build

def cmd_build(args):
    rnd = random.Random(7)
    splits = collections.defaultdict(list)
    for split in ("train", "valid", "test"):                     # task 1: v1 article data as it is
        for r in read(Path(args.data) / f"{split}.jsonl"):
            splits[split].append({"task": "article", "messages": r["messages"]})
    for r in read(OUT / "write.jsonl"):                           # task 2: same split as its paper
        splits[r["split"]].append({"task": "write", "messages": r["messages"]})
    synth = [r for r in read(OUT / "classify.jsonl") if r["split"] is None]
    rnd.shuffle(synth)
    n = len(synth) // 10
    for i, r in enumerate(synth):                                 # task 3: synthetic 80/10/10, papers keep their split
        splits["test" if i < n else "valid" if i < 2 * n else "train"].append({"task": "classify", "messages": r["messages"]})
    for r in read(OUT / "classify.jsonl"):
        if r["split"]:
            splits[r["split"]].append({"task": "classify", "messages": r["messages"]})
    data = OUT / "data"
    data.mkdir(parents=True, exist_ok=True)
    summary = {}
    for split, rows in splits.items():
        rnd.shuffle(rows)
        with open(data / f"{split}.jsonl", "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        summary[split] = dict(collections.Counter(r["task"] for r in rows))
    kinds = collections.Counter(json.loads(r["messages"][-1]["content"])["criterion"] for r in read(OUT / "classify.jsonl"))
    summary["classify_kinds"] = dict(kinds)
    (data / "summary.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    print(f"Upload {data}/train.jsonl, valid.jsonl, test.jsonl (+ keshav.jsonl) as the Kaggle dataset harness-data-v2")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("write", "synth", "classify", "build"):
        p = sub.add_parser(name)
        p.add_argument("--data", default=str(Path(__file__).resolve().parent / "out" / "train-ergo" / "data"))
        p.add_argument("--teacher", default=TEACHER)
        p.add_argument("--generator", default=GENERATOR)
        p.add_argument("--workers", type=int, default=8)
        p.add_argument("--limit", type=int, default=0)
        p.add_argument("--per-kind", type=int, default=50)
        p.add_argument("--papers", type=int, default=300)
    args = ap.parse_args(argv)
    {"write": cmd_write, "synth": cmd_synth, "classify": cmd_classify, "build": cmd_build}[args.cmd](args)


if __name__ == "__main__":
    main()
