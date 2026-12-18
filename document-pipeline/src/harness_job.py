"""Harness document from one evidence folder, started from the portal.

The portal writes a request object (the S3 -> SQS notification on users/ brings it to evidence-worker):
    users/<owner>/harness-requests/<request id>.json
    {"folderIdentity": "<sha256([case id, folder id])>", "folderIdentities": [folder + its sub-folders],
     "folderName": "...", "beneficiary": "Keshav Kaushik"}
<owner> is computed by the portal from the signed-in user, so a request can only read that user's evidence.

Steps
  1. status     index.json gets a "processing" entry (the portal shows "Preparing ...")
  2. read       every processed upload in the folder: derived/users/<owner>/<case>/files/<folder>/.../chunks.jsonl
  3. extract    the Harness model (Bedrock Custom Model Import, HARNESS_MODEL_ARN) reads each paper into a record;
                a record that fails the checks (article.check), or misses a key field, goes to Ergo instead
  4. retraction OpenAlex is_retracted for each DOI (never trusted from a model alone)
  5. document   harness_document.py: select journal articles, write paragraphs (Ergo), lay out the PDF, publish
  6. status     the entry becomes "ready" with the PDF, or "failed" with a short reason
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
TEACHER = os.environ.get("HARNESS_TEACHER", "us.amazon.ergo-1.0")
WRITER = os.environ.get("HARNESS_WRITER", "us.amazon.ergo-1.0")
WORKERS = int(os.environ.get("HARNESS_WORKERS", "8"))
MIN_CHARS = 200                     # same chunk filter as the training data (make_pairs --min-chars)
KEY_FIELDS = ("publication_type", "title", "authors")
RESERVE_SECONDS = 150               # stop calling the writer when the Lambda has less time left than this

s3 = boto3.client("s3", config=Config(retries={"max_attempts": 8, "mode": "adaptive"}))


def is_request(key):
    return bool(REQUEST_KEY.match(key))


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

def folder_chunks(bucket, owner, folder_identities):
    """{doc_id: [chunks]} and {doc_id: docling.json key} for every processed upload in the folders."""
    import make_pairs
    papers, sources = {}, {}
    markers = [f"/files/{f}/" for f in folder_identities]
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=f"derived/users/{owner}/"):
        for o in page.get("Contents", []):
            k = o["Key"]
            if not k.endswith("/chunks.jsonl") or not any(m in k for m in markers):
                continue
            chunks = make_pairs.read_jsonl(s3.get_object(Bucket=bucket, Key=k)["Body"].read().decode("utf-8"))
            chunks = [c for c in chunks if len((c.get("text") or "").strip()) >= MIN_CHARS]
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
    client = boto3.client("bedrock-runtime", region_name=region,
                          config=Config(read_timeout=300, retries={"max_attempts": 3}))

    def ask(system, user, max_tokens=1500):
        body = json.dumps({"prompt": qwen3_prompt(system, user), "max_tokens": max_tokens, "temperature": 0})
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
    return ask


def extract_paper(doc_id, chunks, furniture_text, beneficiary, student, teacher):
    """(record, source, reason). source = harness | ergo | None."""
    import article
    import labels
    text = article.paper_text(chunks, furniture=furniture_text)
    message = article.message(text, beneficiary)
    reason = "no harness model"
    if student:
        try:
            rec, reason = article.check(labels.parse(student(article.STUDENT_PROMPT, message)), text, beneficiary)
            if rec and all(rec.get(k) for k in KEY_FIELDS):
                return rec, "harness", None
            reason = reason or "key field missing"
        except Exception as e:  # noqa: BLE001
            reason = f"harness model: {type(e).__name__}"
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


# ------------------------------------------------------------------ the job

def run(bucket, key, remaining_ms=lambda: 900_000, student=None, teacher=None, writer=None, openalex=None):
    """Process one request object. Returns a short status string; never raises."""
    import harness_document as hd
    import article
    import make_pairs

    m = REQUEST_KEY.match(key)
    owner, request_id = m["owner"], m["request_id"]
    started = time.time()
    entry = {"requestId": request_id, "status": "processing", "title": "Authorship of scholarly articles",
             "criterion": "Criterion vi · authorship",
             "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")}
    try:
        req = json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
        folder_identity = str(req.get("folderIdentity") or "")
        identities = [f for f in [folder_identity, *(req.get("folderIdentities") or [])]
                      if isinstance(f, str) and FOLDER_IDENTITY.match(f)][:51]
        beneficiary = re.sub(r"[^\w .,'-]", "", str(req.get("beneficiary") or ""), flags=re.UNICODE).strip()[:80]
        folder_name = str(req.get("folderName") or "")[:80]
        entry.update(folder=folder_name, beneficiary=beneficiary,
                     title=f"Authorship of scholarly articles — {beneficiary}" if beneficiary else entry["title"])
        if not FOLDER_IDENTITY.match(folder_identity) or not beneficiary:
            raise ValueError("The request needs a folder and the applicant's name.")
        set_status(bucket, owner, entry)

        papers, sources = folder_chunks(bucket, owner, list(dict.fromkeys(identities)))
        if not papers:
            raise ValueError("No processed papers in this folder yet. Wait until every file shows as indexed.")
        entry["progress"] = f"Reading {len(papers)} papers"
        set_status(bucket, owner, entry)

        if student is None and HARNESS_MODEL_ARN:
            student = harness_model(HARNESS_MODEL_ARN)
        if teacher is None:
            teacher = make_pairs.bedrock_teacher(TEACHER, REGION, 16000, article.TEACHER_PROMPT)
        if openalex is None:
            openalex = openalex_retracted

        def one(item):
            doc_id, chunks = item
            rec, source, reason = extract_paper(doc_id, chunks, furniture(bucket, sources[doc_id]),
                                                beneficiary, student, teacher)
            if rec and openalex(rec.get("doi")):
                rec["retracted"] = True
            return {"doc_id": doc_id, "file_name": chunks[0].get("file_name") or "", "rec": rec,
                    "source": source, "reason": reason}

        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            results = list(pool.map(one, papers.items()))
        records = [{"rec": r["rec"], "doc_id": r["doc_id"], "file_name": r["file_name"]} for r in results if r["rec"]]
        unread = [r for r in results if not r["rec"]]
        by = {s: sum(1 for r in results if r["source"] == s) for s in ("harness", "ergo")}
        log.info("Harness request %s: %d papers, harness %d, ergo %d, unread %d", request_id, len(results),
                 by["harness"], by["ergo"], len(unread))

        use, skip = hd.select(records)
        skip += [({"rec": {"title": r["file_name"]}, "file_name": r["file_name"]}, "could not be read") for r in unread]
        if not use:
            raise ValueError(f"None of the {len(results)} papers is a journal article naming {beneficiary} "
                             "in the byline.")
        entry["progress"] = f"Writing {len(use)} article pages"
        set_status(bucket, owner, entry)

        if writer is None:
            writer = make_pairs.bedrock_teacher(WRITER, REGION, 8000, hd.WRITER_PROMPT)

        def write(r):
            if remaining_ms() / 1000 < RESERVE_SECONDS:     # out of time: plain paragraphs built from the record
                r["paras"], r["checked"] = hd.plain_paragraphs(r["rec"], beneficiary), ["plain (time limit)"]
                return r
            return hd.write_one(writer, r, beneficiary)

        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            list(pool.map(write, use))

        stamp = dt.datetime.now(dt.timezone.utc)
        slug = re.sub(r"[^a-z0-9]+", "-", beneficiary.lower()).strip("-")[:40] or "applicant"
        file = f"authorship-{slug}-{stamp:%Y%m%d-%H%M%S}.pdf"
        local = f"/tmp/{file}"
        pages = hd.make_pdf(use, skip, beneficiary, local)
        s3.upload_file(local, bucket, f"users/{owner}/harness-documents/{file}",
                       ExtraArgs={"ContentType": "application/pdf", "Tagging": "harness-generated=true"})
        os.remove(local)
        entry.update(status="ready", file=file, papers=len(use), pages=pages, progress=None,
                     extracted={"harness": by["harness"], "ergo": by["ergo"], "unread": len(unread)},
                     seconds=round(time.time() - started))
        set_status(bucket, owner, {k: v for k, v in entry.items() if v is not None})
        return "harness-document"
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
