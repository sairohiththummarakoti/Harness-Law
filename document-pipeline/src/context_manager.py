"""Context manager: decides which evidence chunks the model sees.

Steps, in order:
  1. search: the question itself, plus the scenario's search queries for each criterion the question
     is about (max MAX_CRITERIA_SEARCHES), every search limited to the caller's scope as today;
  2. merge the hits by chunk, keeping the best score;
  3. quality filter: drop scrambled or empty text (broken PDF text layers);
  4. score floor: drop weak matches;
  5. duplicate removal: keep one copy of the same passage; when two files share several identical
     passages (the same document uploaded twice), use only the better-matching file;
  6. token budget: keep the best chunks that fit, never cutting a chunk.
Returns the kept hits plus counts of what was dropped and why, for logs and evaluation.
"""
import hashlib
import re
from dataclasses import dataclass, field

import rag_store

MAX_CRITERIA_SEARCHES = 3      # criteria searched per question, on top of the question itself
QUERIES_PER_CRITERION = 1      # scenario search queries used per criterion
FETCH_FACTOR = 2               # hits fetched per search = k x this, so filtering still leaves k clean hits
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

    def summary(self):
        return {"kept": len(self.hits), "searches": self.searches, "criteria": self.criteria,
                "dropped": dict(self.dropped), "evidence_tokens": self.evidence_tokens}


def _drop(ctx, reason):
    ctx.dropped[reason] = ctx.dropped.get(reason, 0) + 1


def queries_for(question, scenario, criteria):
    """[(label, query)]: the question first, then scenario queries for the question's criteria."""
    out = [("question", question)]
    for c in [c for c in criteria if c in scenario.search_queries][:MAX_CRITERIA_SEARCHES]:
        for q in scenario.search_queries[c][:QUERIES_PER_CRITERION]:
            out.append((c, f"{question} {q}"))
    return out


def gather(question, scenario, criteria, *, k, user_ids, case=None, doc_id=None, index=None,
           min_score=0.0, budget_tokens=10000, search=None):
    """Kept hits (best first, at most k) and what was dropped. `search` is injectable for tests."""
    search = search or rag_store.search
    ctx = Context(hits=[], criteria=list(criteria))
    merged = {}
    for label, q in queries_for(question, scenario, criteria):
        ctx.searches += 1
        for h in search(q, k=k * FETCH_FACTOR, doc_id=doc_id, include_back_matter=True,
                        user_ids=user_ids, case=case, index=index):
            key = h.get("chunk_id") or hashlib.sha256((h.get("text") or "").encode()).hexdigest()
            score = float(h.get("score") or 0)
            if key not in merged or score > float(merged[key].get("score") or 0):
                merged[key] = {**h, "matched": label}
    ranked = sorted(merged.values(), key=lambda h: float(h.get("score") or 0), reverse=True)

    clean = []
    for h in ranked:
        ok, why = quality(h.get("text"))
        if not ok:
            _drop(ctx, why)
        elif float(h.get("score") or 0) < min_score:
            _drop(ctx, "low_score")
        else:
            clean.append((h, _shingles(h.get("text"))))

    copies = _copy_files(clean)
    kept, kept_shingles, used = [], [], 0
    for h, sh in clean:
        if _file(h) in copies:
            _drop(ctx, "duplicate_file")
            continue
        if any(_same(sh, other) for other in kept_shingles):
            _drop(ctx, "duplicate")
            continue
        if len(kept) >= k:
            _drop(ctx, "over_k")
            continue
        cost = estimate_tokens(h.get("text")) + 30            # + the source header line
        if used + cost > budget_tokens:
            _drop(ctx, "over_budget")
            continue
        kept.append(h)
        kept_shingles.append(sh)
        used += cost
    ctx.hits, ctx.evidence_tokens = kept, used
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
