"""Context manager: decides which evidence chunks the model sees.

Ask your evidence runs one fixed, linear sequence (the agreed spec; change the spec before the code):

  1. retrieve   Q = {q} + {q + scenario query(c) : c in K(q)}; top N per query from S3 Vectors, inside
                the caller's scope; cos_i(d) = (1 + cos(E(qi), E(d))) / 2
  2. merge      Reciprocal Rank Fusion: RRF(d) = sum_i 1 / (60 + rank_i(d)); cos(d) = max_i cos_i(d);
                candidates = top 100 by RRF (one re-rank call holds up to 100 chunks)
  3. rerank     r(d) = Reranker(q, text(d)) in 0..1, one call (Bedrock Rerank API);
                if the re-ranker is off or cannot be reached: r(d) = cos(d)
  4. fuse       final(d) = alpha * r(d) + (1 - alpha) * cos(d)
  5. prune      in this order, each drop logged with its reason:
                a junk (scrambled / not text / too short), b final(d) < tau,
                c whole-file copies, d near-duplicate passages (Jaccard of 5-word sequences >= 0.90)
  6. select     best final first; keep while |kept| < k and evidence tokens <= budget
Then the prompt assembler builds the prompt (stage 7), the model answers (8) and citations are checked (9).

The Harness job uses clean_folder() below: it does not rank, only drops junk and reads copies once.
"""
import hashlib
import logging
import re
import time
from dataclasses import dataclass, field

import rag_store

log = logging.getLogger(__name__)

MAX_CRITERIA_SEARCHES = 3      # criteria searched per question, on top of the question itself
QUERIES_PER_CRITERION = 1      # scenario search queries used per criterion
CANDIDATES_PER_SEARCH = 30     # N: hits fetched per search (stage 1)
RRF_K = 60                     # Reciprocal Rank Fusion constant (stage 2), the standard value
MAX_RERANK = 100               # candidates sent to the re-ranker: one Bedrock re-rank query holds 100 chunks
RERANK_TEXT_CHARS = 4000       # text sent per chunk to the re-ranker (a chunk is at most ~1,000 tokens)
ALPHA = 0.8                    # stage 4 weight of the re-ranker score
COPY_MIN_PASSAGES = 2          # two files sharing this many identical passages are copies of one document
SINGLE_CHAR_LIMIT = 0.40       # quality: max share of 1-character tokens
MIN_LETTER_SHARE = 0.50        # quality: min share of letters among non-space characters
MIN_CHARS = 40                 # quality: shorter text is not evidence
DUP_JACCARD = 0.90             # duplicates: word-shingle overlap at or above this


def estimate_tokens(text):
    """About 4 characters per token for English; conservative for budgeting."""
    return max(1, len(text or "") // 4 + 1)


def quality(text):
    """(ok, reason). Catches text layers that come out as letters separated by spaces."""
    t = (text or "").strip()
    if len(t) < MIN_CHARS:
        return False, "too_short"
    tokens = t.split()
    singles = sum(1 for w in tokens if len(w) == 1 and w.isalpha())
    if tokens and singles / len(tokens) > SINGLE_CHAR_LIMIT:
        return False, "scrambled"
    chars = [ch for ch in t if not ch.isspace()]
    if chars and sum(ch.isalpha() for ch in chars) / len(chars) < MIN_LETTER_SHARE:
        return False, "not_text"
    return True, ""


def _shingles(text, n=5):
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return {" ".join(words[i:i + n]) for i in range(max(1, len(words) - n + 1))}


def _same(a, b):
    if not a or not b:
        return False
    return len(a & b) / len(a | b) >= DUP_JACCARD


def _file(h):
    return h.get("file_id") or h.get("doc_id") or h.get("file_name") or ""


def _copy_files(clean):
    """Files that repeat another, better-matching file: COPY_MIN_PASSAGES or more identical passages."""
    first_seen, shared = {}, {}
    for h, _ in clean:
        first_seen.setdefault(_file(h), len(first_seen))       # clean is best-first: lower = better file
    for i, (a, sa) in enumerate(clean):
        for b, sb in clean[i + 1:]:
            fa, fb = _file(a), _file(b)
            if fa != fb and _same(sa, sb):
                pair = tuple(sorted((fa, fb), key=first_seen.get))
                shared[pair] = shared.get(pair, 0) + 1
    return {worse for (better, worse), n in shared.items() if n >= COPY_MIN_PASSAGES}


@dataclass
class Context:
    hits: list
    searches: int = 0
    criteria: list = field(default_factory=list)
    dropped: dict = field(default_factory=dict)
    evidence_tokens: int = 0
    candidates: int = 0
    reranker: str = ""
    stages: list = field(default_factory=list)          # [(stage, chunks after it)] in order

    def summary(self):
        return {"kept": len(self.hits), "searches": self.searches, "criteria": self.criteria,
                "candidates": self.candidates, "reranker": self.reranker, "stages": self.stages,
                "dropped": dict(self.dropped), "evidence_tokens": self.evidence_tokens}


def _drop(ctx, reason):
    ctx.dropped[reason] = ctx.dropped.get(reason, 0) + 1


def _key(h):
    return h.get("chunk_id") or hashlib.sha256((h.get("text") or "").encode()).hexdigest()


def queries_for(question, scenario, criteria):
    """[(label, query)]: the question first, then scenario queries for the question's criteria."""
    out = [("question", question)]
    for c in [c for c in criteria if c in scenario.search_queries][:MAX_CRITERIA_SEARCHES]:
        for q in scenario.search_queries[c][:QUERIES_PER_CRITERION]:
            out.append((c, f"{question} {q}"))
    return out


# ------------------------------------------------------------------ stage 1: retrieve

def retrieve(queries, search, *, n, scope):
    """[(label, [hits best first])] - one ranked list per query, each limited to the caller's scope."""
    return [(label, list(search(q, k=n, include_back_matter=True, **scope))) for label, q in queries]


# ------------------------------------------------------------------ stage 2: merge (RRF)

def rrf(ranks, k=RRF_K):
    """Reciprocal Rank Fusion of the 1-based ranks one chunk got in each search."""
    return sum(1.0 / (k + r) for r in ranks)


def merge_rrf(lists, limit=MAX_RERANK):
    """One candidate per chunk: rrf (fused rank), cos (best cosine score), matched (searches that found it).
    Returns candidates sorted by rrf, best first, at most `limit`."""
    merged = {}
    for label, hits in lists:
        for rank, h in enumerate(hits, 1):
            c = merged.setdefault(_key(h), {**h, "ranks": [], "matched": [], "cos": 0.0})
            c["ranks"].append(rank)
            c["matched"].append(label)
            c["cos"] = max(c["cos"], float(h.get("score") or 0))
    out = list(merged.values())
    for c in out:
        c["rrf"] = rrf(c["ranks"])
    out.sort(key=lambda c: (c["rrf"], c["cos"]), reverse=True)
    return out[:limit]


# ------------------------------------------------------------------ stage 3: rerank

_rerank_down_until = 0.0        # after a failure, skip the re-ranker for 10 minutes instead of failing every call


def bedrock_reranker(model_id, region):
    """score(question, texts) -> [relevance 0..1 per text], with the Bedrock Rerank API (one query)."""
    import boto3
    from botocore.config import Config
    client = boto3.client("bedrock-agent-runtime", region_name=region,
                          config=Config(connect_timeout=3, read_timeout=10, retries={"max_attempts": 2}))
    arn = f"arn:aws:bedrock:{region}::foundation-model/{model_id}"

    def score(question, texts):
        resp = client.rerank(
            queries=[{"type": "TEXT", "textQuery": {"text": question}}],
            sources=[{"type": "INLINE", "inlineDocumentSource": {"type": "TEXT", "textDocument": {"text": t}}}
                     for t in texts],
            rerankingConfiguration={"type": "BEDROCK_RERANKING_MODEL", "bedrockRerankingConfiguration": {
                "numberOfResults": len(texts), "modelConfiguration": {"modelArn": arn}}})
        scores = [0.0] * len(texts)
        for r in resp.get("results", []):
            scores[r["index"]] = float(r["relevanceScore"])
        return scores
    score.name = model_id
    return score


def rerank(question, candidates, reranker):
    """Sets c["r"] on every candidate; r = cos when the re-ranker is off or fails.
    Returns what scored them: the model id, or "fallback: <reason>"."""
    global _rerank_down_until
    if reranker is None:
        how = "fallback: off"
    elif time.time() < _rerank_down_until:
        how, reranker = "fallback: re-ranker unavailable", None
    else:
        how = getattr(reranker, "name", "reranker")
    if reranker is not None and candidates:
        try:
            texts = [(c.get("text") or "")[:RERANK_TEXT_CHARS] for c in candidates]
            for c, r in zip(candidates, reranker(question, texts)):
                c["r"] = float(r)
            return how
        except Exception as e:  # noqa: BLE001 - a question never fails because of the re-ranker
            log.warning("re-ranker failed, using cosine scores: %s", type(e).__name__)
            _rerank_down_until = time.time() + 600
            how = f"fallback: {type(e).__name__}"
    for c in candidates:
        c["r"] = c["cos"]
    return how


# ------------------------------------------------------------------ stage 4: fuse

def fuse(candidates, alpha=ALPHA):
    """final = alpha * r + (1 - alpha) * cos, then best first."""
    for c in candidates:
        c["final"] = alpha * c["r"] + (1 - alpha) * c["cos"]
        c["score"] = c["final"]                         # the score callers and citations see
    candidates.sort(key=lambda c: c["final"], reverse=True)
    return candidates


# ------------------------------------------------------------------ stage 5: prune

def prune(ctx, candidates, tau):
    """Rules in order: a junk, b below tau, c whole-file copies, d near-duplicate passages."""
    survivors = []
    for c in candidates:                                # a + b
        ok, why = quality(c.get("text"))
        if not ok:
            _drop(ctx, why)
        elif c["final"] < tau:
            _drop(ctx, "low_score")
        else:
            survivors.append((c, _shingles(c.get("text"))))
    copies = _copy_files(survivors)                     # c
    out, kept_shingles = [], []
    for c, sh in survivors:
        if _file(c) in copies:
            _drop(ctx, "duplicate_file")
        elif any(_same(sh, other) for other in kept_shingles):     # d
            _drop(ctx, "duplicate")
        else:
            out.append(c)
            kept_shingles.append(sh)
    return out


# ------------------------------------------------------------------ stage 6: select

def select(ctx, candidates, k, budget_tokens):
    """Best final first; keep while fewer than k and the evidence fits the budget. Never cuts a chunk."""
    kept, used = [], 0
    for c in candidates:
        if len(kept) >= k:
            _drop(ctx, "over_k")
            continue
        cost = estimate_tokens(c.get("text")) + 30      # + the source header line
        if used + cost > budget_tokens:
            _drop(ctx, "over_budget")
            continue
        kept.append(c)
        used += cost
    return kept, used


# ------------------------------------------------------------------ the sequence

def gather(question, scenario, criteria, *, k, user_ids, case=None, doc_id=None, index=None,
           min_score=0.0, budget_tokens=10000, search=None, reranker=None, alpha=ALPHA,
           candidates_per_search=CANDIDATES_PER_SEARCH):
    """Stages 1-6 in order. `search` and `reranker` are injectable; reranker=None ranks by cosine."""
    search = search or rag_store.search
    ctx = Context(hits=[], criteria=list(criteria))
    queries = queries_for(question, scenario, criteria)
    ctx.searches = len(queries)
    lists = retrieve(queries, search, n=candidates_per_search,
                     scope={"user_ids": user_ids, "case": case, "doc_id": doc_id, "index": index})
    ctx.stages.append(("retrieve", sum(len(h) for _, h in lists)))
    cands = merge_rrf(lists)
    ctx.candidates = len(cands)
    ctx.stages.append(("merge", len(cands)))
    ctx.reranker = rerank(question, cands, reranker)
    ctx.stages.append(("rerank", len(cands)))
    fuse(cands, alpha)
    pruned = prune(ctx, cands, min_score)
    ctx.stages.append(("prune", len(pruned)))
    ctx.hits, ctx.evidence_tokens = select(ctx, pruned, k, budget_tokens)
    ctx.stages.append(("select", len(ctx.hits)))
    return ctx


# ------------------------------------------------------------------ whole documents (Harness job)

def _norm_hash(text):
    return hashlib.sha256(" ".join(re.findall(r"[a-z0-9]+", (text or "").lower())).encode()).hexdigest()


def clean_folder(papers):
    """Harness job: clean a folder's documents before the model reads them.

    papers = {doc_id: [chunks]}. Returns (clean_papers, skipped {doc_id: note}, chunk_drops {reason: n}).
      - drops scrambled / non-text chunks from every document (quality());
      - a document with nothing readable left is skipped: "text could not be read";
      - a document whose passages mostly repeat a fuller document in the folder (the same file uploaded
        twice) is skipped as "copy of <file>", so it is read and summarized once.
    """
    drops, skipped, cleaned = {}, {}, {}
    for doc_id, chunks in papers.items():
        good = []
        for c in chunks:
            ok, why = quality(c.get("text"))
            if ok:
                good.append(c)
            else:
                drops[why] = drops.get(why, 0) + 1
        if good:
            cleaned[doc_id] = good
        else:
            skipped[doc_id] = "text could not be read (scanned or damaged PDF)"
    seen, out = {}, {}                                   # passage hash -> doc_id; fuller documents first
    for doc_id, chunks in sorted(cleaned.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        hashes = {_norm_hash(c.get("text")) for c in chunks}
        shared = {}
        for h in hashes:
            if h in seen:
                shared[seen[h]] = shared.get(seen[h], 0) + 1
        twin = max(shared, key=shared.get) if shared else None
        if twin and shared[twin] >= COPY_MIN_PASSAGES and shared[twin] >= 0.5 * len(hashes):
            twin_name = papers[twin][0].get("file_name") or "another document"
            same = twin_name == (chunks[0].get("file_name") or "")
            skipped[doc_id] = "same file uploaded twice" if same else f"copy of {twin_name}"
            continue
        out[doc_id] = chunks
        for h in hashes:
            seen.setdefault(h, doc_id)
    return {d: out[d] for d in papers if d in out}, skipped, drops
