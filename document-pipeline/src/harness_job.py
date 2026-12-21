"""Harness document from one evidence folder, started from the portal.

The portal writes a request object (the S3 -> SQS notification on users/ brings it to evidence-worker):
    users/<owner>/harness-requests/<request id>.json
    {"folderIdentity": "<sha256([case id, folder id])>", "folderIdentities": [folder + its sub-folders],
     "folderName": "...", "beneficiary": "<profile name, may be empty>"}
<owner> is computed by the portal from the signed-in user, so a request can only read that user's evidence.

Steps
  1. status     index.json gets a "processing" entry (the portal shows "Preparing ...")
  2. read       every processed upload in the folder (and its sub-folders):
                derived/users/<owner>/<case>/files/<folder>/.../chunks.jsonl
  3. sort       per document: the Harness model (HARNESS_MODEL_ARN) reads it as a scholarly article; when that is
                not a checked article by the applicant, the classifier (HARNESS_CLASSIFIER, a Bedrock model) sorts
                it to its EB-1A criterion (awards, judging, press, membership, ...) with quoted facts
  4. retraction OpenAlex is_retracted for each article DOI (never trusted from a model alone)
  5. document   evidence_document.py: one section per EB-1A criterion found, plus a summary of every other
                document under its own heading (a chemistry book is summarized, not rejected); PDF, publish
  6. status     the entry becomes "ready" with the PDF, "failed" with a short reason, or "cancelled" when the
                user pressed Stop (checked between steps and before each document)
Never raises: a failed request is reported in index.json, so SQS does not retry it five times.
"""
import datetime as dt
import json
import logging
import os
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import boto3
from botocore.config import Config

log = logging.getLogger()

REQUEST_KEY = re.compile(r"^users/(?P<owner>[0-9a-f]{64})/harness-requests/(?P<request_id>[0-9a-f-]{8,64})\.json$")
FOLDER_IDENTITY = re.compile(r"^[0-9a-f]{64}$")
REGION = os.environ.get("AWS_REGION", "us-east-2")
HARNESS_MODEL_ARN = os.environ.get("HARNESS_MODEL_ARN", "")
# Harness model only by default (fast, no outside teacher): a record that fails the checks is listed as
# "could not be read", and the paragraphs are built by code from the record. Set a Bedrock model ID
# (e.g. us.amazon.ergo-1.0) to bring back the teacher fallback or a model writer.
TEACHER = os.environ.get("HARNESS_TEACHER", "none")
# sorts every non-article document to its EB-1A criterion; "harness" = the Harness model itself (v2)
CLASSIFIER = os.environ.get("HARNESS_CLASSIFIER", os.environ.get("LLM_MODEL_ID", "qwen.qwen3-235b-a22b-2507-v1:0"))
WRITER = os.environ.get("HARNESS_WRITER", "plain")
# "v2" = clean each folder first (context_manager.clean_folder): drop scrambled text, read copies once
CONTEXT = os.environ.get("HARNESS_CONTEXT", "v1")
WORKERS = int(os.environ.get("HARNESS_WORKERS", "8"))
MIN_CHARS = 200                     # same chunk filter as the training data (make_pairs --min-chars)
KEY_FIELDS = ("publication_type", "title", "authors")
RESERVE_SECONDS = 150               # stop calling the writer when the Lambda has less time left than this

s3 = boto3.client("s3", config=Config(retries={"max_attempts": 8, "mode": "adaptive"}))


def is_request(key):
    return bool(REQUEST_KEY.match(key))


class Stopped(Exception):
    """The user pressed Stop in the portal (it writes <request>.cancel next to the request)."""


def stop_requested(bucket, key):
    try:
        s3.head_object(Bucket=bucket, Key=key[: -len(".json")] + ".cancel")
        return True
    except Exception:  # noqa: BLE001  (no marker: keep going)
        return False


# ------------------------------------------------------------------ status in index.json

def index_key(owner):
    return f"users/{owner}/harness-documents/index.json"


def set_status(bucket, owner, entry):
    """Insert or replace the entry with this request id (newest first)."""
    key = index_key(owner)
    try:
        index = json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
    except Exception:  # noqa: BLE001  (first document for this user)
        index = {"documents": []}
    docs = [d for d in index.get("documents", []) if d.get("requestId") != entry.get("requestId")]
    index["documents"] = [entry] + docs
    s3.put_object(Bucket=bucket, Key=key, Body=json.dumps(index, indent=1).encode(),
                  ContentType="application/json", Tagging="harness-generated=true")


# ------------------------------------------------------------------ read the folder

def folder_chunks(bucket, owner, folder_identities, prefix=None):
    """{doc_id: [chunks]} and {doc_id: docling.json key} for every processed upload in the folders
    (or, for local testing, everything under derived/users/<owner>/<prefix>)."""
    import make_pairs
    papers, sources = {}, {}
    markers = [f"/files/{f}/" for f in folder_identities]
    root = f"derived/users/{owner}/" + (prefix.strip("/") + "/" if prefix else "")
    keys = [o["Key"] for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=root)
            for o in page.get("Contents", []) if o["Key"].endswith("/chunks.jsonl")
            and (prefix or any(m in o["Key"] for m in markers))]

    def read(k):
        chunks = make_pairs.read_jsonl(s3.get_object(Bucket=bucket, Key=k)["Body"].read().decode("utf-8"))
        return k, [c for c in chunks if len((c.get("text") or "").strip()) >= MIN_CHARS]

    with ThreadPoolExecutor(max_workers=16) as pool:                 # many small reads: in parallel
        for k, chunks in pool.map(read, keys):
            if chunks:
                doc_id = chunks[0].get("doc_id") or k
                papers[doc_id] = chunks
                sources[doc_id] = k.rsplit("/", 1)[0] + "/docling.json"
    return papers, sources


def furniture(bucket, key):
    import article
    try:
        return article.furniture_text(json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read()))
    except Exception:  # noqa: BLE001  (header lines are a bonus)
        return ""


# ------------------------------------------------------------------ extract

def qwen3_prompt(system, user):
    """Qwen3 chat format with thinking off: exactly what the model saw in training."""
    return (f"<|im_start|>system\n{system}<|im_end|>\n<|im_start|>user\n{user}<|im_end|>\n"
            "<|im_start|>assistant\n<think>\n\n</think>\n\n")


def harness_model(arn, region=REGION):
    """ask(task, user) for the imported Harness model. task = read | classify | write: the prompt is built by
    the prompt assembler (versioned, checked against what the model was trained on). Every call is recorded
    in ask.log (task, prompt parts, trained, hash, tokens; never the text). A raw system text in place of a
    task still works, for scripts written before the assembler."""
    import threading

    import prompt_assembler as pa
    client = boto3.client("bedrock-runtime", region_name=region,
                          config=Config(read_timeout=300, retries={"max_attempts": 3}))
    lock = threading.Lock()

    def ask(task_or_system, user, max_tokens=None):
        if task_or_system in pa.TRAINED:
            prompt = pa.harness_prompt(task_or_system, user)
            max_tokens = max_tokens or pa.HARNESS_MAX_TOKENS[task_or_system]
            with lock:
                ask.log.append({"task": task_or_system, "parts": prompt.ref, "trained": prompt.trained,
                                "hash": prompt.hash, "tokens": prompt.tokens()})
            text = prompt.raw()
        else:
            text, max_tokens = qwen3_prompt(task_or_system, user), max_tokens or 1500
        body = json.dumps({"prompt": text, "max_tokens": max_tokens, "temperature": 0})
        for _ in range(10):                                  # cold start: the model loads on the first call
            try:
                resp = json.loads(client.invoke_model(modelId=arn, body=body, accept="application/json",
                                                      contentType="application/json")["body"].read())
                break
            except client.exceptions.ModelNotReadyException:
                time.sleep(20)
        else:
            raise RuntimeError("Harness model not ready")
        if "choices" in resp:
            c = resp["choices"][0]
            return c.get("text") or (c.get("message") or {}).get("content", "")
        return resp.get("generation") or resp.get("outputs", [{}])[0].get("text", "")
    ask.log = []
    return ask


def prompt_summary(student):
    """{"read": "harness_read#cde4b65d", ...} for the request status, plus the tasks whose prompt differs from
    what the model was trained on (empty when all match)."""
    log_ = getattr(student, "log", None) or []
    parts = {e["task"]: e["parts"] for e in log_}
    untrained = sorted({e["task"] for e in log_ if not e["trained"]})
    return parts, untrained


def extract_paper(text, beneficiary, student, teacher):
    """Article record for one document: (record, source, reason). source = harness | ergo | None."""
    import article
    import labels
    message = article.message(text, beneficiary)
    reason = "no harness model"
    if student:
        try:
            rec, reason = article.check(labels.parse(student("read", message)), text, beneficiary)
            if rec and all(rec.get(k) for k in KEY_FIELDS):
                return rec, "harness", None
            reason = reason or "key field missing"
        except Exception as e:  # noqa: BLE001
            reason = f"harness model: {type(e).__name__}"
    if teacher is None:                                       # Harness model only
        return None, None, reason
    try:
        raw, _ = teacher(message)
        rec, why = article.check(labels.parse(raw), text, beneficiary)
        if rec:
            return rec, "ergo", reason
        return None, None, f"{reason}; ergo: {why}"
    except Exception as e:  # noqa: BLE001
        return None, None, f"{reason}; ergo: {type(e).__name__}"


def openalex_retracted(doi, timeout=8):
    """True / False from OpenAlex, None when unknown (no DOI, not found, no network)."""
    if not doi:
        return None
    url = "https://api.openalex.org/works/doi:" + urllib.parse.quote(doi.strip().lower(), safe="/")
    if os.environ.get("OPENALEX_API_KEY"):
        url += "?api_key=" + os.environ["OPENALEX_API_KEY"]
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "harness-law"}),
                                    timeout=timeout) as r:
            return bool(json.loads(r.read()).get("is_retracted"))
    except Exception:  # noqa: BLE001
        return None


def read_document(doc_id, chunks, *, beneficiary, student, teacher, classifier, openalex, furniture_text=""):
    """One document -> {"kind": article | evidence | unread, "rec", "source", "reason"}."""
    import article
    import evidence_document as ed
    base = {"doc_id": doc_id, "file_name": chunks[0].get("file_name") or ""}
    text = article.paper_text(chunks, furniture=furniture_text)
    rec, source, reason = None, None, "no article model"
    if student or teacher:                              # 1. a scholarly article by the applicant?
        rec, source, reason = extract_paper(text, beneficiary, student, teacher)
    if ed.is_article(rec):
        if openalex(rec.get("doi")):
            rec["retracted"] = True
        return {**base, "kind": "article", "rec": rec, "source": source}
    if classifier:                                      # 2. any other EB-1A evidence
        try:
            cls, why = ed.classify(classifier, text, beneficiary)
        except Exception as e:  # noqa: BLE001
            cls, why = None, type(e).__name__
        if cls:
            return {**base, "kind": "evidence", "rec": cls, "source": "classifier"}
        reason = f"{reason}; classifier: {why}"
    if rec:                                             # an article record without the applicant
        return {**base, "kind": "article", "rec": rec, "source": source}
    return {**base, "kind": "unread", "rec": None, "source": None, "reason": reason}


def skipped_result(doc_id, chunks, note):
    return {"doc_id": doc_id, "file_name": (chunks[0].get("file_name") if chunks else "") or "", "kind": "unread",
            "rec": None, "source": None, "reason": note, "note": note}


# ------------------------------------------------------------------ the job

def run(bucket, key, remaining_ms=lambda: 900_000, student=None, teacher=None, writer=None, openalex=None,
        classifier=None):
    """Process one request object. Returns a short status string; never raises."""
    import harness_document as hd
    import article
    import evidence_document as ed
    import make_pairs

    m = REQUEST_KEY.match(key)
    owner, request_id = m["owner"], m["request_id"]
    started = time.time()
    entry = {"requestId": request_id, "status": "processing", "title": "EB-1A evidence summary",
             "criterion": "EB-1A criteria",
             "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")}
    try:
        req = json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
        folder_identity = str(req.get("folderIdentity") or "")
        identities = [f for f in [folder_identity, *(req.get("folderIdentities") or [])]
                      if isinstance(f, str) and FOLDER_IDENTITY.match(f)][:51]
        beneficiary = re.sub(r"[^\w .,'-]", "", str(req.get("beneficiary") or ""), flags=re.UNICODE).strip()[:80]
        folder_name = str(req.get("folderName") or "")[:80]
        entry.update(folder=folder_name, beneficiary=beneficiary or None, title=f"Harness document — {folder_name or 'evidence'}")
        if not FOLDER_IDENTITY.match(folder_identity):
            raise ValueError("Choose a folder of evidence.")
        set_status(bucket, owner, entry)

        def checkpoint():
            if stop_requested(bucket, key):
                raise Stopped()

        checkpoint()
        papers, sources = folder_chunks(bucket, owner, list(dict.fromkeys(identities)))
        if not papers:
            raise ValueError("No processed documents in this folder yet. Wait until every file shows as indexed.")
        entry["progress"] = f"Reading {len(papers)} documents"
        checkpoint()
        set_status(bucket, owner, entry)
        stop = {"now": False}

        if student is None and HARNESS_MODEL_ARN:
            student = harness_model(HARNESS_MODEL_ARN)
        if teacher is None and TEACHER not in ("", "none"):
            teacher = make_pairs.bedrock_teacher(TEACHER, REGION, 16000, article.TEACHER_PROMPT)
        if classifier is None and CLASSIFIER == "harness" and student:          # Harness model v2: one model for all
            classifier = lambda m: (student("classify", m), {})  # noqa: E731
        elif classifier is None and CLASSIFIER not in ("", "none", "harness"):
            classifier = make_pairs.bedrock_teacher(CLASSIFIER, REGION, 2000, ed.CLASSIFY_PROMPT)
        if openalex is None:
            openalex = openalex_retracted

        skipped, cleaned = {}, {}
        if CONTEXT == "v2":                                    # drop scrambled text, read copies once
            import context_manager
            originals = papers
            papers, skipped, cleaned = context_manager.clean_folder(papers)
            skipped = {d: (originals[d], note) for d, note in skipped.items()}
            log.info("Harness request %s: clean-up dropped chunks %s, skipped documents %d",
                     request_id, json.dumps(cleaned, sort_keys=True), len(skipped))

        def one(item):
            doc_id, chunks = item
            if stop["now"] or stop_requested(bucket, key):        # Stop pressed: skip the remaining documents
                stop["now"] = True
                return {"doc_id": doc_id, "file_name": chunks[0].get("file_name") or "", "kind": "unread",
                        "rec": None, "source": None, "reason": "stopped"}
            return read_document(doc_id, chunks, beneficiary=beneficiary, student=student, teacher=teacher,
                                 classifier=classifier, openalex=openalex,
                                 furniture_text=furniture(bucket, sources[doc_id]))

        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            results = list(pool.map(one, papers.items()))
        results += [skipped_result(d, chunks, note) for d, (chunks, note) in skipped.items()]
        by = {k: sum(1 for r in results if r["kind"] == k) for k in ("article", "evidence", "unread")}
        log.info("Harness request %s: %d documents, articles %d (harness %d), other evidence %d, unread %d",
                 request_id, len(results), by["article"], sum(1 for r in results if r["source"] == "harness"),
                 by["evidence"], by["unread"])

        if stop["now"]:
            raise Stopped()
        sections, others, supporting, not_used = ed.build(results, beneficiary)
        if not sections and not others and not supporting:
            raise ValueError(f"None of the {len(results)} documents in this folder could be read. "
                             "Check that every file shows as indexed.")
        n_exhibits = sum(len(v) for v in sections.values()) + len(others)
        entry["progress"] = f"Writing {n_exhibits} sections"
        checkpoint()
        set_status(bucket, owner, entry)

        if writer is None and WRITER == "harness" and student:
            writer = lambda m: (student("write", m), {})  # noqa: E731
        elif writer is None and WRITER not in ("", "plain", "none", "harness"):
            writer = make_pairs.bedrock_teacher(WRITER, REGION, 8000, hd.WRITER_PROMPT)
        if writer and remaining_ms() / 1000 > RESERVE_SECONDS:     # optional model-written article paragraphs
            with ThreadPoolExecutor(max_workers=WORKERS) as pool:
                list(pool.map(lambda r: hd.write_one(writer, r, beneficiary), sections.get("scholarly_articles", [])))

        prompts, untrained = prompt_summary(student)
        if untrained:                                        # the model is reading prompts it was not trained on
            log.warning("Harness request %s: prompts differ from training for %s", request_id, ", ".join(untrained))
        stamp = dt.datetime.now(dt.timezone.utc)
        slug = re.sub(r"[^a-z0-9]+", "-", (beneficiary or folder_name).lower()).strip("-")[:40] or "documents"
        file = f"harness-{slug}-{stamp:%Y%m%d-%H%M%S}.pdf"
        local = f"/tmp/{file}"
        checkpoint()
        pages, title, label = ed.make_pdf(sections, others, supporting, not_used, beneficiary, folder_name, local)
        s3.upload_file(local, bucket, f"users/{owner}/harness-documents/{file}",
                       ExtraArgs={"ContentType": "application/pdf", "Tagging": "harness-generated=true"})
        os.remove(local)
        entry.update(status="ready", file=file, title=title, criterion=label, papers=n_exhibits, pages=pages,
                     progress=None, sections={**{c: len(v) for c, v in sections.items()}, **({"other": len(others)} if others else {})},
                     extracted={"articles": by["article"], "other": by["evidence"], "unread": by["unread"],
                                **({"skipped": len(skipped), "chunksDropped": cleaned} if CONTEXT == "v2" else {})},
                     seconds=round(time.time() - started), prompts=prompts or None,
                     promptWarning=(f"prompt differs from training: {', '.join(untrained)}" if untrained else None))
        set_status(bucket, owner, {k: v for k, v in entry.items() if v is not None})
        return "harness-document"
    except Stopped:
        entry.update(status="cancelled", error="Stopped.")
        entry.pop("progress", None)
        try:
            set_status(bucket, owner, entry)
        except Exception:  # noqa: BLE001
            log.exception("Could not record the stop for %s", key)
        return "harness-stopped"
    except Exception as e:  # noqa: BLE001  (reported to the portal, never retried by SQS)
        log.exception("Harness request %s failed", key)
        entry.update(status="failed", error=(str(e) if isinstance(e, ValueError) else
                                             "Harness could not prepare this document. Please try again.")[:300])
        entry.pop("progress", None)
        try:
            set_status(bucket, owner, entry)
        except Exception:  # noqa: BLE001
            log.exception("Could not record the failure for %s", key)
        return "harness-failed"


def keep_warm(arn=None):
    """One tiny call so Bedrock keeps a copy of the Harness model loaded (it unloads after a few idle minutes).
    Called by the scheduled {"warm_harness": true} ping and at the start of every request."""
    arn = arn or HARNESS_MODEL_ARN
    if not arn:
        return {"warm_harness": "no model"}
    started = time.time()
    client = boto3.client("bedrock-runtime", region_name=REGION, config=Config(read_timeout=60, retries={"max_attempts": 1}))
    try:
        client.invoke_model(modelId=arn, body=json.dumps({"prompt": "ok", "max_tokens": 1}),
                            accept="application/json", contentType="application/json")
        state = "warm"
    except client.exceptions.ModelNotReadyException:
        state = "loading"                                    # the call itself starts the load
    except Exception as e:  # noqa: BLE001
        state = f"error: {type(e).__name__}"
    return {"warm_harness": state, "seconds": round(time.time() - started, 2)}
