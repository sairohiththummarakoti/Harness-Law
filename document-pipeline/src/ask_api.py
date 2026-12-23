"""rag-ask Lambda: the portal's "Ask your evidence" backend.

Invoked by the portal server (never by a browser) with lambda:InvokeFunction, signed with
AWS SigV4. The portal decides WHO may see WHAT from its own signed-in session and passes
the result as `scope`; this function only enforces that scope on every search.

Request (JSON):
    {
      "question": "Which awards did I receive in 2024?",
      "scope": {"user_ids": ["<sha256 of portal user id>", ...]}   # applicant: self; attorney: clients
               | {"all": true},                                      # owner/admin only
      "case": "Awards",            # optional: one evidence folder (the slug in the S3 key)
      "file_id": "<upload hash>",  # optional: one document
      "k": 6,                      # optional: chunks to retrieve (1..ASK_MAX_K)
      "scenario": "researcher-articles-judging",   # optional (ASK_CONTEXT=v2): scenario id
      "case_criteria": ["vi", "iv"],               # optional (ASK_CONTEXT=v2): criteria claimed on the case
      "actor": {"id": "<sha256>", "role": "applicant|attorney|admin|owner"}   # for logs only
    }

Response (JSON):
    {"ok": true, "found": true, "answer": "... [1] ... [2]",
     "citations": [{"n": 1, "cited": true, "file_id", "file_name", "case", "source_key",
                    "pages", "section", "score", "snippet"}, ...],
     "usage": {...}, "model": "...",
     "context": {"scenario", "parts", "prompt_hash", "kept", "searches", "criteria", "dropped", ...}}  # v2 only
    {"ok": false, "error": "bad_request" | "internal", "message": "..."}
"""
import json
import logging
import re
import time

import rag_answer
import settings

log = logging.getLogger()
log.setLevel(logging.INFO)

HEX64 = re.compile(r"^[0-9a-f]{64}$")
SLUG = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
ROLES = {"applicant", "attorney", "admin", "owner"}
CRITERIA = ("i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x")

EVIDENCE_PROMPT = (
    "You help an immigration applicant and their attorney find facts in the applicant's own evidence "
    "documents (EB-1A / O-1 petitions). Answer using ONLY the numbered sources provided. "
    "Cite every factual statement with the number of the source that contains it, in square brackets, "
    "e.g. [1] or [2][3]; check that the cited source really contains the statement. "
    "State only what the sources say explicitly. Do not infer, assume or combine facts into a conclusion "
    "the sources do not state (for example, do not conclude where someone studied from where their advisor works). "
    "If the sources do not state the answer, say clearly that the uploaded documents do not state it, "
    "and then, if useful, quote the closest related fact with its citation. "
    "Do not use outside knowledge and do not give legal advice. "
    "Keep names, dates, numbers and titles exactly as written in the sources."
)


class BadRequest(ValueError):
    pass


def parse_request(event):
    """Validated request dict. Raises BadRequest with a message safe to show the portal."""
    if isinstance(event, str):
        event = json.loads(event)
    if isinstance(event, dict) and isinstance(event.get("body"), str):   # Function URL / API Gateway
        event = json.loads(event["body"])
    if not isinstance(event, dict):
        raise BadRequest("The request must be a JSON object.")

    question = event.get("question")
    if not isinstance(question, str) or not question.strip():
        raise BadRequest("Ask a question.")
    question = question.strip()
    if len(question) > settings.ASK_MAX_QUESTION_CHARS:
        raise BadRequest(f"Keep the question under {settings.ASK_MAX_QUESTION_CHARS} characters.")

    scope = event.get("scope")
    if not isinstance(scope, dict):
        raise BadRequest("A scope is required.")
    if scope.get("all") is True:
        user_ids = None                                   # owner/admin: every user
    else:
        user_ids = scope.get("user_ids")
        if not isinstance(user_ids, list) or not all(isinstance(u, str) and HEX64.match(u) for u in user_ids):
            raise BadRequest("scope.user_ids must be a list of user IDs.")
        if len(user_ids) > settings.ASK_MAX_USERS:
            raise BadRequest("Too many users in scope.")
        user_ids = sorted(set(user_ids))                  # [] is allowed and finds nothing

    case = event.get("case")
    if case is not None and not (isinstance(case, str) and SLUG.match(case)):
        raise BadRequest("case must be an evidence folder name.")
    file_id = event.get("file_id")
    if file_id is not None and not (isinstance(file_id, str) and HEX64.match(file_id)):
        raise BadRequest("file_id must be a document ID.")

    k = event.get("k", settings.ASK_DEFAULT_K)
    if not isinstance(k, int) or isinstance(k, bool) or not 1 <= k <= settings.ASK_MAX_K:
        raise BadRequest(f"k must be between 1 and {settings.ASK_MAX_K}.")

    actor = event.get("actor") if isinstance(event.get("actor"), dict) else {}
    role = actor.get("role") if actor.get("role") in ROLES else "unknown"
    actor_id = actor.get("id") if isinstance(actor.get("id"), str) and HEX64.match(actor["id"]) else ""
    if user_ids is None and role not in {"admin", "owner"}:      # a request with no valid role never sees everyone
        raise BadRequest("Only administrators can search every user.")

    scenario = event.get("scenario")
    if scenario is not None and not (isinstance(scenario, str) and SLUG.match(scenario)):
        raise BadRequest("scenario must be a scenario id.")
    case_criteria = event.get("case_criteria") or []
    if not (isinstance(case_criteria, list) and all(c in CRITERIA for c in case_criteria)):
        raise BadRequest("case_criteria must be a list of criteria i..x.")

    return {"question": question, "user_ids": user_ids, "case": case, "file_id": file_id, "k": k,
            "role": role, "actor_id": actor_id, "scenario": scenario, "case_criteria": case_criteria}


def citations(result):
    cited = set(result["cited"])
    out = []
    for n, h in enumerate(result["sources"], 1):
        text = " ".join((h.get("text") or "").split())
        out.append({
            "n": n,
            "cited": n in cited,
            "file_id": h.get("file_id") or h.get("doc_id"),
            "file_name": rag_answer.paper_name(h.get("source_pdf"), h.get("file_name")),
            "case": h.get("case"),
            "source_key": h.get("source_key"),
            "pages": h.get("pages") or [],
            "section": " > ".join(h.get("headings") or []),
            "score": round(float(h.get("score") or 0), 4),
            "snippet": text[:400] + ("..." if len(text) > 400 else ""),
        })
    return out


_RERANKER = []


def _reranker():
    """The Bedrock re-ranker, built once per Lambda container; None when RERANK_MODEL is empty (cosine only)."""
    if not _RERANKER:
        import context_manager
        _RERANKER.append(context_manager.bedrock_reranker(settings.RERANK_MODEL, settings.RERANK_REGION)
                         if settings.RERANK_MODEL else None)
    return _RERANKER[0]


def ask_v2(req):
    """Scenario router -> context manager -> prompt assembler -> the same answer model."""
    import context_manager
    import prompt_assembler
    import scenario_router

    scenario, why = scenario_router.pick(req["question"], req.get("scenario"), req.get("case_criteria"))
    criteria = scenario_router.criteria_in(req["question"])
    ctx = context_manager.gather(req["question"], scenario, criteria, k=req["k"], user_ids=req["user_ids"],
                                 case=req["case"], doc_id=req["file_id"], index=settings.EVIDENCE_INDEX,
                                 min_score=settings.ASK_TAU, budget_tokens=settings.ASK_EVIDENCE_BUDGET,
                                 reranker=_reranker(), alpha=settings.RERANK_ALPHA,
                                 candidates_per_search=settings.ASK_CANDIDATES)
    context = {"scenario": scenario.ref, "scenario_reason": why, "pipeline": settings.ASK_PIPELINE_VERSION,
               "alpha": settings.RERANK_ALPHA, "tau": settings.ASK_TAU, **ctx.summary()}
    if not ctx.hits:
        return {"ok": True, "found": False, "answer": NOT_FOUND, "citations": [], "usage": {},
                "model": settings.LLM_MODEL_ID, "context": context}
    prompt = prompt_assembler.assemble_answer(req["question"], scenario, ctx.hits, criteria)
    text, usage = rag_answer.call_llm(prompt.user, system=prompt.system)
    cited = [n for n in rag_answer.cited_numbers(text) if 1 <= n <= len(ctx.hits)]
    context.update(parts=prompt.ref, prompt_hash=prompt.hash, prompt_tokens=prompt.tokens())
    return {"ok": True, "found": True, "answer": text,
            "citations": citations({"sources": ctx.hits, "cited": cited}),
            "usage": usage or {}, "model": settings.LLM_MODEL_ID, "context": context}


NOT_FOUND = ("I couldn't find this in the uploaded documents. Try rephrasing, or check that the file has "
             "finished processing.")


def ask(req):
    if settings.ASK_CONTEXT == "v2":
        return ask_v2(req)
    result = rag_answer.answer(
        req["question"], k=req["k"], doc_id=req["file_id"], include_back_matter=True,
        user_ids=req["user_ids"], case=req["case"], index=settings.EVIDENCE_INDEX,
        system=EVIDENCE_PROMPT, min_score=settings.ASK_MIN_SCORE)
    found = bool(result["sources"])
    return {
        "ok": True,
        "found": found,
        "answer": result["answer"] if found else NOT_FOUND,
        "citations": citations(result),
        "usage": result.get("usage") or {},
        "model": settings.LLM_MODEL_ID,
    }


def handler(event, context):
    started = time.time()
    try:
        req = parse_request(event)
    except (BadRequest, json.JSONDecodeError) as e:
        log.info("ask rejected: %s", e)
        return {"ok": False, "error": "bad_request", "message": str(e)}

    # Logs carry hashed IDs only (first 12 chars), never the question or document text.
    scope = "all" if req["user_ids"] is None else f"{len(req['user_ids'])} user(s)"
    try:
        out = ask(req)
    except Exception:
        log.exception("ask failed actor=%s role=%s scope=%s", req["actor_id"][:12], req["role"], scope)
        return {"ok": False, "error": "internal", "message": "The evidence search is temporarily unavailable."}
    ctx = out.get("context") or {}
    log.info("ask actor=%s role=%s scope=%s case=%s k=%d found=%s sources=%d cited=%d ms=%d "
             "context=%s scenario=%s parts=%s prompt=%s reranker=%s stages=%s dropped=%s",
             req["actor_id"][:12], req["role"], scope, req["case"] or "-", req["k"], out["found"],
             len(out["citations"]), sum(c["cited"] for c in out["citations"]), (time.time() - started) * 1000,
             settings.ASK_CONTEXT, ctx.get("scenario", "-"), ctx.get("parts", "-"), ctx.get("prompt_hash", "-"),
             ctx.get("reranker", "-"), json.dumps(ctx.get("stages", [])), json.dumps(ctx.get("dropped", {}), sort_keys=True))
    return out
