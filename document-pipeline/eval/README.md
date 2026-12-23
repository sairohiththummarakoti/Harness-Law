# RAG evaluation: Arize Phoenix tracing + RAGAS scores

Runs the questions in `golden_set.jsonl` through the same code `rag-ask` uses, from a laptop.
Each question becomes one trace in Phoenix (retrieval chunks + scores, the Qwen3 prompt, answer and tokens),
then RAGAS scores it. Nothing in AWS changes; a full run of 10 questions costs a few cents on Bedrock.

## Setup (once)
    /opt/homebrew/bin/python3.12 -m venv ~/harness-work/eval-venv
    source ~/harness-work/eval-venv/bin/activate
    pip install arize-phoenix ragas langchain-aws openinference-instrumentation-bedrock opentelemetry-sdk boto3 "opensearch-py>=2.4,<4" requests

## Run
    phoenix serve                                    # terminal 1, UI at http://localhost:6006
    export AWS_PROFILE=harness                       # terminal 2
    python eval/run_eval.py --user-id <hashed user id> --case test --limit 3 --no-ragas   # tracing only
    python eval/run_eval.py --user-id <hashed user id> --case test                          # tracing + RAGAS

## Metrics
| Metric | Step | Meaning |
| --- | --- | --- |
| llm_context_precision_with_reference | retrieval | relevant chunks ranked at the top |
| context_recall | retrieval | retrieved chunks contain every fact the reference needs |
| faithfulness | generation | every claim in the answer is supported by the chunks |
| answer_relevancy | generation | the answer addresses the question |
| answer_correctness | generation | the answer matches the reference |
| hit_rate | retrieval | the expected file is among the top k |
| refusal_accuracy | generation | unanswerable questions get "not found" |

Results: `eval/reports/eval-<time>.csv` (per question) and `-summary.json`; scores are also attached to each trace in Phoenix.
The judge model defaults to the same Qwen3 model as the app (`--judge-model` to change).

## Whole pipeline in one trace (`trace_pipeline.py`)

Uploads a file the same way the portal does, waits for the evidence-worker, and draws every step
in Phoenix with its real start and end time, followed by your question(s), all in **one trace**
(project `harness-pipeline`):

```
python document-pipeline/eval/trace_pipeline.py --user-id $U \
  --pdf ~/Downloads/Demo-Press-and-Membership-Evidence.pdf \
  --question "Which magazine featured Arjun Mehra and when?"
```

Steps shown: upload to S3 → SQS wait → evidence-worker (download, Docling convert, document.txt,
docling.json, chunking, chunks.jsonl, Titan embeddings, OpenSearch index) → question (Titan embeds
the question, OpenSearch k-NN, Qwen3 answer). The terminal prints the same times as a table.

- Needs the worker version that writes `derived/upload-<hash>/timings.json` (deployed on merge to main).
- `--pdf` uploads into folder `pipeline-demo`; that file is indexed for the user but is not listed in the
  portal (the portal lists files from its own database). To trace a file uploaded in the portal, use `--latest`.
- `--scope file|case|all` sets what the question searches (default: only this file).

## Purging test uploads (`purge_uploads.py`)

`trace_pipeline.py --pdf` tags its uploads `harness-purge=true` (add `--keep` to skip); the worker copies
the tag to the derived files. An S3 lifecycle rule deletes tagged objects after 1 day. To remove a test
upload completely now, including its chunks in OpenSearch (which the lifecycle rule does not touch):

```
python document-pipeline/eval/purge_uploads.py --user-id $U --tagged          # dry run
python document-pipeline/eval/purge_uploads.py --user-id $U --tagged --yes    # delete
```
Also `--case <folder>`, `--since YYYY-MM-DD` and `--key <upload key>`. Portal uploads have a record in
the portal database: delete those in the portal.

## OCR routing and derived files

- Before Docling, `src/classify.py` (PyMuPDF) labels each PDF native / scanned / hybrid. Native → Docling
  with OCR off; scanned and hybrid → OCR on (hybrid moves to AWS Textract when that route is built).
  The trace shows it as step `classify` with the type and route. `OCR_ROUTING=false` turns routing off
  (then `DOCLING_OCR` applies to every PDF).
- Derived files now go to `derived/users/.../upload-<hash>/` instead of `users/.../derived/...`, so the
  worker's own outputs no longer trigger the S3 → SQS notification on `users/`. The scripts read both places.
- Hybrid PDFs (`HYBRID_ROUTE=textract`, default): PyMuPDF renders only the scanned pages (200 dpi) and
  Textract AnalyzeDocument (LAYOUT) reads them, one page per call, 4 at a time; Docling with OCR off reads
  the text pages; the parts are joined in page order. Shown as step `textract`. If Textract fails (e.g. no
  permission) the worker logs it and uses Docling with OCR on for the whole PDF. Billed per scanned page.
  The worker role needs `textract:AnalyzeDocument`.

## Parallel conversion and keep-warm

- `src/parallel_convert.py`: the worker splits a PDF into Docling ranges of `FANOUT_PAGES` (5) pages,
  converts the first range itself and sends the others to copies of the worker (synchronous Lambda
  invokes) at the same time; Textract reads a hybrid PDF's scanned pages in parallel. A copy that fails
  or is still running `FANOUT_HEDGE_S` (10 s) after the worker's own work is converted locally instead.
  The trace shows each range as a `Docling part` step (`where here` or `where lambda`).
- Keep-warm: an EventBridge rule invokes the worker every 5 minutes with `{"warm": 4}`; the worker loads
  the Docling models in 4 containers at once. Settings: `FANOUT=false` turns fan-out off.

## Vector store: S3 Vectors

`VECTOR_STORE` selects where chunks are written (worker) and searched (rag-ask, scripts): `s3vectors`
(bucket `harnesslaw-evidence-vectors`, index `evidence-chunks`) or `opensearch`. It is a Lambda environment
variable, so switching back is a configuration change. The eval scripts default to `s3vectors`.
Backfill all existing documents: `python document-pipeline/eval/s3vectors_trial.py load --user-id all`.
The keep-warm ping now converts a one-page sample, because Docling loads its models on the first
conversion, not when the converter is created.
