# Document pipeline: PDF → text → chunks

> **Portal evidence (production):** uploads to `harnesslaw-prod-evidence` are processed by the
> **evidence-worker** (SQS → Docling → chunks → per-user RAG). See "Portal evidence pipeline" below.
> The `aiharness/biomed-drug-research/` flow is the original test pipeline.

Turns uploaded PDFs (typed or scanned) into structured text and LLM-ready chunks,
fully automatically, using the open-source [Docling](https://github.com/docling-project/docling)
library from IBM Research for both conversion and chunking.

```
 S3 upload                       Lambda: pdf-to-text                        Lambda: docling-chunker
 ─────────                       ───────────────────                        ───────────────────────
 pdf/…/file.pdf  ──(S3 event)──▶ Docling convert (layout, tables, OCR)  ──▶ txt/…/file.txt   (readable markdown)
                                 + recovery check (see below)           ──▶ json/…/file.json ──(S3 event)──▶ Docling HybridChunker
                                                                                                             + 100-token overlap
                                                                                                         ──▶ chunks/…/file.jsonl
                                                                                                                  │ (S3 event)
                                                                         Lambda: rag-indexer ◀────────────────────┘
                                                                         Titan Text Embeddings V2 (Bedrock)
                                                                         ──▶ OpenSearch Serverless vector index (RAG)
 on any error ─────────────────────────────────────────────────────────▶ failed/…/file.json
```

Subfolders are mirrored at every stage: `pdf/client1/a.pdf` → `txt/client1/a.txt`,
`json/client1/a.json`, `chunks/client1/a.jsonl`.

## AWS resources

| Resource | Name | Purpose |
|---|---|---|
| S3 bucket | `aiharness` (us-east-2) | All inputs and outputs, under `biomed-drug-research/` (`ROOT_PREFIX`) |
| ECR repository | `docling-lambda` | The container image (Docling, models, code) |
| CodeBuild project | `docling-image-build` | Builds `docker/Dockerfile` and pushes it to ECR |
| Lambda | `pdf-to-text` | Image, handler `pdf_to_text.handler`; 3008 MB, 15 min |
| Lambda | `docling-chunker` | Same image, handler `chunker.handler`; 2048 MB, 5 min |
| IAM role | `pdf-to-text-lambda-role` | Both Lambdas: read/write `aiharness/*`, CloudWatch logs |
| Lambda | `rag-indexer` | Zip (python3.12), handler `indexer.handler`; embeds chunks and indexes them |
| OpenSearch Serverless | collection `harness-rag` (NextGen, vector search, endpoint `https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws`), index `biomed-chunks` | RAG vector store; scales to zero when idle |
| Bedrock models | `amazon.titan-embed-text-v2:0`; `qwen.qwen3-235b-a22b-2507-v1:0` | 1,024-dimension embeddings; answer generation |
| S3 notifications | see `infra/s3-notification.json` | `pdf/*.pdf` → pdf-to-text, `json/*.json` → docling-chunker, `chunks/*.jsonl` → rag-indexer |

Both Lambdas run the **same image**; only the handler differs. Docling's models
and the tokenizer are baked into the image, so nothing is downloaded at run time
and documents never leave AWS.

## How it works

### 1. PDF → Docling document (`src/pdf_to_text.py`)

- Docling converts the PDF with layout analysis, table structure and OCR for scanned pages,
  `PAGE_WINDOW` pages at a time (`src/windows.py`); the parts are joined with `DoclingDocument.concatenate`.
- Outputs: `txt/` (markdown, for people) and `json/` (the full `DoclingDocument`, for chunking).
  The JSON is written last because it triggers the chunker.

**Recovery check (`src/recovery.py`).** On some dense pages Docling's layout model labels a
table as a picture and drops its text (seen on Linux, not on macOS: a borderline model decision).
After converting, we compare Docling's text with the text embedded in the PDF. If Docling kept
less than 60% (`RECOVERY_RATIO`), the page content is rebuilt with pdfplumber and added to the
*same* Docling document as real text and table items under the heading
"Recovered from PDF structure", so the markdown and the chunks both contain it.
Scanned pages have no embedded text and are unaffected.

### 2. Docling document → chunks (`src/chunker.py`)

Uses Docling's **HybridChunker**:
- follows the document's structure (sections, paragraphs, list items, tables);
- splits anything over the token limit and merges small neighbours that share the same headings;
- repeats table headers when a table spans several chunks;
- `contextualize()` prefixes each chunk with its section headings.

Docling has no overlap setting, so one step is added: each chunk starts with the last ~100 tokens
of the previous chunk. HybridChunker is given `MAX_TOKENS − OVERLAP_TOKENS` so that
overlap + content stays within `MAX_TOKENS`.

Chunks never cross a section boundary, so a short section gives a smaller chunk; the
1,000-token maximum always holds.

Tokens are counted with tiktoken `cl100k_base` through Docling's `OpenAITokenizer`
(change `TOKEN_ENCODING` to match the LLM that will read the chunks).

**Output format** — one JSON object per line in `chunks/…/file.jsonl`:

```json
{"chunk_id": "client1__letter::0003", "doc_id": "client1__letter", "chunk_index": 3, "total_chunks": 9,
 "source_pdf": "s3://aiharness/biomed-drug-research/pdf/client1/letter.pdf",
 "source_json": "s3://aiharness/biomed-drug-research/json/client1/letter.json",
 "text": "…", "headings": ["Evidence", "Judging"], "pages": [2, 3],
 "labels": ["table", "text"], "has_table": true, "overlap_tokens": 98, "token_count": 941}
```

### 3. Chunks → RAG vector index (`src/indexer.py`, `src/rag_store.py`)

- Each chunk's text is embedded with **Amazon Titan Text Embeddings V2** (1,024 dimensions,
  normalized, up to 8K input tokens; our chunks are ≤ 1,000), several chunks in parallel.
- The vector and the chunk's metadata (`text`, `headings`, `pages`, `has_table`, `source_pdf`, …)
  are stored in an **OpenSearch Serverless NextGen vector collection** (cosine similarity).
  NextGen collections scale to zero when idle and support custom document IDs.
- Document ID = `chunk_id`, so re-processing a paper **overwrites** its chunks; chunks of that
  paper that no longer exist are deleted (Serverless has no `delete_by_query`).
- New chunks are searchable about 5 seconds after indexing.

**Asking questions (`scripts/ask.py`, `src/rag_answer.py`).** The question is embedded and a k-NN
search returns the closest chunks. Back-matter sections (References, Abbreviations,
Acknowledgements, Funding, …) are skipped by default because they match keywords without being
evidence (`--include-back-matter` to keep them). With `--answer`, the chunks are numbered and sent to
an LLM on Bedrock (Converse API; default **Qwen3 235B**, `qwen.qwen3-235b-a22b-2507-v1:0`, an
open-weight model served by Bedrock), which must answer only from them and cite each claim as `[n]`.
Citations that do not match a source are dropped.

```bash
export OPENSEARCH_ENDPOINT=https://<collection-id>.aoss.us-east-2.on.aws
python3 scripts/ask.py "What drugs are used to treat Chagas disease?"            # top chunks
python3 scripts/ask.py "What drugs are used to treat Chagas disease?" --answer   # answer + citations
python3 scripts/ask.py "..." --answer --model openai.gpt-oss-120b-1:0            # another Bedrock model
```

## Portal evidence pipeline (`src/worker.py`, `src/evidence_paths.py`)

```
portal upload  users/<user_id>/<folder>/files/<folder_id>/upload-<hash>-<name>.<ext>
               (user_id = sha256(portal user), folder_id is shared by a folder, <hash> = this file)
      │  S3 ObjectCreated (prefix users/)
      ▼
SQS harnesslaw-prod-evidence-jobs  (dead-letter queue after 5 failed tries)
      ▼
Lambda evidence-worker  (same image, handler worker.handler, batch size 1, max 5 at once)
  1. skip anything that is not a portal upload (derived/ files, healthchecks, other prefixes)
  2. Docling converts the file: PDF (5-page windows + recovery check), DOCX/ODT/RTF, PPTX/ODP,
     XLSX/ODS/CSV, images (OCR), EML/MSG, HTML/MD/TXT
  3. writes, next to the upload:  derived/upload-<hash>/ document.txt · docling.json · chunks.jsonl
  4. Titan embeddings → OpenSearch index `evidence-chunks`, each chunk tagged with
     user_id, case (folder), file_id (<hash>), folder_id, file_name, source_key
  5. tags the upload: pipeline-status = processing → indexed | unsupported | failed, chunks = N
     (failed also writes derived/upload-<hash>/error.json and is retried by SQS)

portal chat "Ask your evidence"  (app/api/evidence/ask → lib/evidence-ask.ts)
      │  server picks the scope from the session, SigV4 lambda:InvokeFunction
      ▼
Lambda rag-ask  (zip, handler ask_api.handler)
  validates the request → k-NN search filtered by user_id (+ folder) → Qwen3 answer with [n] citations
  → {answer, citations: file name, folder, pages, snippet, file_id}; the portal links file_id to upload-<hash>
```

**Per-user isolation.** `rag_store.search(..., user_ids=[...], case=...)` filters every k-NN search
by user (and optionally case) *before* ranking. The portal server decides `user_ids` from the
authenticated session: an applicant gets only their own ID, an attorney their clients' IDs (once the portal stores
attorney-client links), an admin/owner their own or `None` (all, chosen in the UI and logged). An empty list returns nothing.

## Configuration (Lambda environment variables)

| Variable | Default | Used by |
|---|---|---|
| `ROOT_PREFIX` | `biomed-drug-research/` | both: dataset folder; `pdf/ txt/ json/ chunks/ failed/` live inside it |
| `DOCLING_LOW_MEMORY` | `true` | pdf-to-text: batch size 1 and a short queue between Docling stages (lower peak memory) |
| `PAGE_WINDOW` | `5` | pdf-to-text: convert this many pages at a time and join them with `DoclingDocument.concatenate`; `0` = whole document |
| `RECOVERY_RATIO` | `0.6` | pdf-to-text |
| `MAX_TOKENS` / `OVERLAP_TOKENS` | `1000` / `100` | chunker |
| `TOKEN_ENCODING` | `cl100k_base` | chunker |
| `OPENSEARCH_ENDPOINT` | (required) | rag-indexer, ask.py: collection endpoint |
| `OPENSEARCH_INDEX` | `biomed-chunks` | rag-indexer, ask.py |
| `EMBED_MODEL_ID` / `EMBED_DIMENSIONS` | `amazon.titan-embed-text-v2:0` / `1024` | rag-indexer, ask.py |
| `EMBED_WORKERS` | `8` | rag-indexer: parallel Bedrock calls |
| `EVIDENCE_INDEX` / `MAX_FILE_MB` | `evidence-chunks` / `50` | evidence-worker |
| `LLM_MODEL_ID` / `LLM_MAX_TOKENS` | `qwen.qwen3-235b-a22b-2507-v1:0` / `1200` | ask.py `--answer` |

## Repository layout

```
document-pipeline/
├── src/                    Lambda code (copied into the image)
│   ├── pdf_to_text.py      handler: PDF → txt + Docling JSON
│   ├── recovery.py         detects and recovers text Docling dropped
│   ├── windows.py          converts long PDFs a few pages at a time and joins the parts
│   ├── chunker.py          handler: Docling JSON → chunks (HybridChunker + overlap)
│   ├── worker.py           handler: portal uploads via SQS → Docling → chunks → per-user RAG
│   ├── evidence_paths.py   portal key layout, supported formats, derived/ paths
│   ├── ask_api.py          rag-ask Lambda: the portal's "Ask your evidence" backend
│   ├── indexer.py          handler: chunks → embeddings → OpenSearch (RAG)
│   ├── rag_store.py        Bedrock embeddings, OpenSearch client, index mapping, search
│   ├── rag_answer.py       LLM answer with numbered citations (Bedrock Converse)
│   └── settings.py         environment settings and S3 layout
├── docker/Dockerfile       the shared image
├── buildspec.yml           CodeBuild: build and push the image (manual path)
├── tests/
│   ├── test_pipeline.py    unit tests (offline, no ML models)
│   ├── test_rag.py         RAG indexer/search tests with fake Bedrock and OpenSearch
│   ├── test_worker.py      evidence-worker tests (routing, outputs, tags, failures, user filter)
│   ├── test_ask_api.py     rag-ask tests (scope per role, validation, not-found guard)
│   ├── selftest_build.py   runs during the image build; the build fails if content is lost
│   └── data/               test PDF (fictional data)
├── infra/                  S3 trigger config, IAM policies (Lambdas, CodeBuild, GitHub deploy role),
│                           OpenSearch data access policy
├── scripts/
│   ├── ask.py                      ask the RAG index: top chunks, or --answer with citations
│   ├── build_indexer_zip.sh        builds the rag-indexer Lambda zip
│   ├── fetch_biomed_papers.py      collects open-access (CC BY / CC0) drug research papers (Europe PMC search + PMC dataset on AWS)
│   └── make_doclaynet_sample.py    pulls test PDFs from IBM's DocLayNet dataset
└── DEPLOY.md               step-by-step deployment commands
```

## Test dataset: biomedical / drug research

`scripts/fetch_biomed_papers.py` finds open-access papers on drug discovery, medicinal
chemistry and pharmacology with the [Europe PMC search API](https://europepmc.org/RestfulWebService)
and downloads their PDFs from NCBI's PMC Open Access dataset on AWS (`s3://pmc-oa-opendata`,
public). Run it in AWS CloudShell. Only CC BY and CC0 papers are kept; `manifest.csv` records title, journal, year, DOI and licence
for each one (needed for attribution).

```bash
python3 scripts/fetch_biomed_papers.py --out /tmp/biomed --count 40
aws s3 cp /tmp/biomed/ s3://aiharness/biomed-drug-research/pdf/europepmc/ --recursive --exclude "manifest.csv"
aws s3 cp /tmp/biomed/manifest.csv s3://aiharness/biomed-drug-research/manifest.csv
```

## CI/CD

GitHub Actions (`.github/workflows/document-pipeline-aws.yml`): every pull request runs the unit
tests; every push to `main` tests, builds and pushes the image, and updates all three Lambdas,
using OIDC (no stored AWS keys). Setup: `DEPLOY.md`, section 0.

## Testing

```bash
pip install -r requirements-dev.txt
pytest tests/        # 42 tests: pipeline, RAG, evidence-worker, rag-ask
```

The image build also runs `tests/selftest_build.py` with the real models and tokenizer.

## Known limitations

- **Lambda memory is capped at 3,008 MB on this account.** Dense pages (financial tables,
  many layout regions) can exceed it and fail with `Runtime.OutOfMemory`. A request to raise the
  limit to 10,240 MB is with AWS Support. Meanwhile, `PAGE_WINDOW` and `DOCLING_LOW_MEMORY` keep the peak down.
  Out-of-memory crashes cannot write to `failed/`; add a Lambda on-failure destination (SQS) to catch them.
- **Concurrency is limited to 10 Lambdas at once** on this account; extra uploads queue automatically.
- **OCR on poor scans** produces some spelling errors.
- **15-minute Lambda limit**: very large PDFs would need ECS Fargate.
- The S3 trigger is case-sensitive: `.PDF` files are not picked up.
