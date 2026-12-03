# Document pipeline: PDF → text → chunks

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
| S3 notifications | see `infra/s3-notification.json` | `pdf/*.pdf` → pdf-to-text, `json/*.json` → docling-chunker |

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

## Configuration (Lambda environment variables)

| Variable | Default | Used by |
|---|---|---|
| `ROOT_PREFIX` | `biomed-drug-research/` | both: dataset folder; `pdf/ txt/ json/ chunks/ failed/` live inside it |
| `DOCLING_LOW_MEMORY` | `true` | pdf-to-text: batch size 1 and a short queue between Docling stages (lower peak memory) |
| `PAGE_WINDOW` | `5` | pdf-to-text: convert this many pages at a time and join them with `DoclingDocument.concatenate`; `0` = whole document |
| `RECOVERY_RATIO` | `0.6` | pdf-to-text |
| `MAX_TOKENS` / `OVERLAP_TOKENS` | `1000` / `100` | chunker |
| `TOKEN_ENCODING` | `cl100k_base` | chunker |

## Repository layout

```
document-pipeline/
├── src/                    Lambda code (copied into the image)
│   ├── pdf_to_text.py      handler: PDF → txt + Docling JSON
│   ├── recovery.py         detects and recovers text Docling dropped
│   ├── windows.py          converts long PDFs a few pages at a time and joins the parts
│   ├── chunker.py          handler: Docling JSON → chunks (HybridChunker + overlap)
│   └── settings.py         environment settings and S3 layout
├── docker/Dockerfile       the shared image
├── buildspec.yml           CodeBuild: build and push the image
├── tests/
│   ├── test_pipeline.py    unit tests (offline, no ML models)
│   ├── selftest_build.py   runs during the image build; the build fails if content is lost
│   └── data/               test PDF (fictional data)
├── infra/                  S3 trigger config and IAM policies
├── scripts/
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

## Testing

```bash
pip install -r requirements-dev.txt
pytest tests/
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
