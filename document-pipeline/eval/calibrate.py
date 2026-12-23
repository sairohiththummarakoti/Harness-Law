"""Calibrate alpha and tau for the linear pipeline (context_manager.gather), on fictional cases only.

    final(d) = alpha * rerank(d) + (1 - alpha) * cosine(d)      chunks with final(d) < tau are dropped

Test set (all fictional, no client data):
  - eval/scenarios/sample_cases.jsonl: 11 questions with labelled chunks (right sources, junk);
  - eval/golden_set.jsonl: 25 questions; the reference answer stands in for the right source of an
    answerable question; unanswerable questions have no right source.
  Every question also gets every OTHER question's right sources as off-topic chunks, so tau is tested
  against realistic near-misses (same applicant, wrong topic).

Scores:
  --live    real scores: Titan v2 cosine in us-east-2 (the same formula as S3 Vectors, (1 + cos) / 2) and the
            Bedrock re-ranker named by --rerank-model in --rerank-region. Sends only the fictional texts above.
  default   dry run with a word-overlap stand-in for both scores. Tests the code; never use its numbers.

For every alpha in --alphas and tau in 0.00, 0.05 ... 0.50:
  recall = right sources kept / right sources       junk = junk chunks kept       noise = off-topic kept / question
Choice: junk = 0 and recall >= --min-recall, then the highest tau (fewest off-topic chunks reach the model);
ties go to lower noise, then to alpha closest to 0.8.

  python eval/calibrate.py
  python eval/calibrate.py --live --rerank-model amazon.rerank-v1:0 --rerank-region us-west-2
  python eval/calibrate.py --live --rerank-model none      tau for today's setting (re-ranker off): Titan only,
                                                           nothing leaves us-east-2; alpha has no effect
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))
os.environ.setdefault("VECTOR_STORE", "s3vectors")

import context_manager  # noqa: E402
import scenario_router  # noqa: E402

TAUS = [round(0.05 * i, 2) for i in range(11)]
COSINE_TAUS = [round(0.50 + 0.01 * i, 2) for i in range(31)]     # (1 + cos) / 2 rarely falls below 0.5


def load_cases(sample_path, golden_path):
    """[{id, question, chunks: [{chunk_id, text, file_name, label}]}]; label = right | junk | off_topic."""
    cases = []
    for line in open(sample_path):
        if not line.strip():
            continue
        c = json.loads(line)
        chunks = []
        for x in c["chunks"]:
            label = "junk" if x.get("bad") else ("right" if x["chunk_id"] in c["expect_kept"] else "off_topic")
            chunks.append({"chunk_id": x["chunk_id"], "text": x["text"], "file_name": x["file_name"], "label": label})
        cases.append({"id": c["id"], "question": c["question"], "chunks": chunks})
    if golden_path and os.path.exists(golden_path):
        for line in open(golden_path):
            if not line.strip():
                continue
            g = json.loads(line)
            chunks = []
            if g.get("answerable") and g.get("reference"):
                chunks.append({"chunk_id": f"{g['id']}-ref", "text": g["reference"],
                               "file_name": f"{g['id']}.pdf", "label": "right"})
            cases.append({"id": g["id"], "question": g["question"], "chunks": chunks})
    rights = [(c["id"], x) for c in cases for x in c["chunks"] if x["label"] == "right"]
    for c in cases:                                             # other questions' right sources = off-topic
        c["chunks"] = c["chunks"] + [{**x, "chunk_id": f"{cid}/{x['chunk_id']}", "label": "off_topic"}
                                     for cid, x in rights if cid != c["id"]]
    return cases


# ------------------------------------------------------------------ scores

def _words(t):
    return set(re.findall(r"[a-z]{3,}", (t or "").lower()))


def overlap(a, b):
    wa, wb = _words(a), _words(b)
    return len(wa & wb) / max(1, len(wa)) if wa else 0.0


def dry_scores(cases):
    """Stand-in scores for the dry run: cosine ~ 0.5 + overlap / 2, rerank ~ overlap."""
    for c in cases:
        for x in c["chunks"]:
            o = overlap(c["question"], x["text"])
            x["cos"], x["r"] = 0.5 + o / 2, o


def live_scores(cases, model, region):
    import rag_store
    reranker = None if model == "none" else context_manager.bedrock_reranker(model, region)
    for c in cases:
        q = rag_store.embed(c["question"])
        texts = [x["text"] for x in c["chunks"]]
        vecs = rag_store.embed_many(texts)
        for x, v in zip(c["chunks"], vecs):
            cos = sum(a * b for a, b in zip(q, v))               # both normalized
            x["cos"] = (1 + cos) / 2                              # the S3 Vectors score
        if reranker is None:                                      # re-ranker off in production: r = cos
            for x in c["chunks"]:
                x["r"] = x["cos"]
        else:
            rs = reranker(c["question"], [t[:context_manager.RERANK_TEXT_CHARS] for t in texts]) if texts else []
            for x, r in zip(c["chunks"], rs):
                x["r"] = r
        print(f"  scored {c['id']}: {len(texts)} chunks", file=sys.stderr)


# ------------------------------------------------------------------ grid

def run_case(c, alpha, tau, k=6, budget=10000):
    by_text = {}
    hits = []
    for x in sorted(c["chunks"], key=lambda x: x["cos"], reverse=True):
        hits.append({"chunk_id": x["chunk_id"], "text": x["text"], "file_name": x["file_name"],
                     "file_id": x["file_name"], "score": x["cos"]})
        by_text[x["text"][:context_manager.RERANK_TEXT_CHARS]] = x["r"]

    def reranker(question, texts):
        return [by_text[t] for t in texts]
    reranker.name = "calibration"
    scenario, _ = scenario_router.pick(c["question"])
    crit = scenario_router.criteria_in(c["question"])
    ctx = context_manager.gather(c["question"], scenario, crit, k=k, user_ids=["calibration"], min_score=tau,
                                 budget_tokens=budget, search=lambda q, **kw: [dict(h) for h in hits],
                                 reranker=reranker, alpha=alpha)
    kept = {h["chunk_id"] for h in ctx.hits}
    label = {x["chunk_id"]: x["label"] for x in c["chunks"]}
    return {"right_kept": sum(1 for i in kept if label[i] == "right"),
            "right": sum(1 for v in label.values() if v == "right"),
            "junk": sum(1 for i in kept if label[i] == "junk"),
            "noise": sum(1 for i in kept if label[i] == "off_topic")}


def grid(cases, alphas, taus=TAUS):
    rows = []
    for a in alphas:
        for t in taus:
            tot = {"right_kept": 0, "right": 0, "junk": 0, "noise": 0}
            for c in cases:
                context_manager._rerank_down_until = 0.0
                for key, v in run_case(c, a, t).items():
                    tot[key] += v
            rows.append({"alpha": a, "tau": t, "recall": tot["right_kept"] / max(1, tot["right"]),
                         "junk": tot["junk"], "noise": tot["noise"] / max(1, len(cases))})
    return rows


def choose(rows, min_recall):
    ok = [r for r in rows if r["junk"] == 0 and r["recall"] >= min_recall]
    if not ok:
        return None
    return max(ok, key=lambda r: (r["tau"], -r["noise"], -abs(r["alpha"] - 0.8)))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cases", default=os.path.join(HERE, "scenarios", "sample_cases.jsonl"))
    p.add_argument("--golden", default=os.path.join(HERE, "golden_set.jsonl"))
    p.add_argument("--alphas", default="0.6,0.7,0.8,0.9")
    p.add_argument("--min-recall", type=float, default=0.95)
    p.add_argument("--live", action="store_true", help="real Titan + re-ranker scores (fictional texts only)")
    p.add_argument("--rerank-model", default="amazon.rerank-v1:0", help='"none" = re-ranker off (final = cosine)')
    p.add_argument("--rerank-region", default="us-west-2")
    p.add_argument("--out", help="write every grid row to this JSON file")
    a = p.parse_args(argv)

    cases = load_cases(a.cases, a.golden)
    print(f"{len(cases)} questions, {sum(len(c['chunks']) for c in cases)} scored chunks "
          f"({'live: Titan + ' + a.rerank_model if a.live else 'DRY RUN: stand-in scores, do not use the values'})")
    if a.live:
        live_scores(cases, a.rerank_model, a.rerank_region)
    else:
        dry_scores(cases)
    if a.live and a.rerank_model == "none":
        rows = grid(cases, [0.8], COSINE_TAUS)                    # final = cosine, so alpha has no effect
    else:
        rows = grid(cases, [float(x) for x in a.alphas.split(",")])

    print(f"\n{'alpha':>6}{'tau':>6}{'recall':>8}{'junk':>6}{'noise/q':>9}")
    for r in rows:
        print(f"{r['alpha']:>6.1f}{r['tau']:>6.2f}{r['recall']:>8.2f}{r['junk']:>6}{r['noise']:>9.2f}")
    best = choose(rows, a.min_recall)
    if a.out:
        json.dump({"live": a.live, "rerank_model": a.rerank_model if a.live else None, "rows": rows,
                   "chosen": best}, open(a.out, "w"), indent=2)
    if not best:
        print(f"\nNo setting keeps recall >= {a.min_recall} with no junk. Keep tau = 0 and review the cases.")
        return 1
    print(f"\nchosen: alpha = {best['alpha']}, tau = {best['tau']}  "
          f"(recall {best['recall']:.2f}, junk {best['junk']}, off-topic kept per question {best['noise']:.2f})")
    if a.live and a.rerank_model == "none":
        print(f"set on rag-ask (re-ranker off): ASK_TAU={best['tau']}")
    elif a.live:
        print(f"set on rag-ask: RERANK_MODEL={a.rerank_model} RERANK_REGION={a.rerank_region} "
              f"RERANK_ALPHA={best['alpha']} ASK_TAU={best['tau']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
