"""All runtime settings, read from Lambda environment variables.

S3 layout (bucket aiharness, under ROOT_PREFIX):
    pdf/     input PDFs (uploads land here)
    txt/     readable markdown text, one .txt per PDF
    json/    Docling document JSON, one .json per PDF (input for chunking)
    chunks/  chunks, one .jsonl per PDF (one chunk per line)
    failed/  a small JSON record for every document that failed

The chunks are also indexed into an OpenSearch Serverless vector index (RAG).
"""
import os


def _env(name, default):
    return os.environ.get(name, default)


# One dataset = one root folder; the stage folders live inside it.
ROOT_PREFIX = _env("ROOT_PREFIX", "biomed-drug-research/")
PDF_PREFIX = ROOT_PREFIX + "pdf/"
TXT_PREFIX = ROOT_PREFIX + "txt/"
JSON_PREFIX = ROOT_PREFIX + "json/"
CHUNKS_PREFIX = ROOT_PREFIX + "chunks/"
FAILED_PREFIX = ROOT_PREFIX + "failed/"

# Docling conversion
DOCLING_ARTIFACTS = _env("DOCLING_ARTIFACTS", "/opt/models")
LOW_MEMORY = _env("DOCLING_LOW_MEMORY", "true").lower() == "true"
# OCR on PDF pages (images always get OCR).
#   OCR_ROUTING=true (default): PyMuPDF classifies each PDF (classify.py): native -> OCR off,
#                               scanned / hybrid -> OCR on
#   OCR_ROUTING=false:          every PDF uses DOCLING_OCR (true/false), e.g. for timing tests
OCR_ROUTING = _env("OCR_ROUTING", "true").lower() == "true"
DOCLING_OCR = _env("DOCLING_OCR", "true").lower() == "true"
SCANNED_MIN_CHARS = int(_env("SCANNED_MIN_CHARS", "50"))            # fewer text characters -> not a text page
SCANNED_MIN_IMAGE_COVER = float(_env("SCANNED_MIN_IMAGE_COVER", "0.5"))  # image share of the page -> scanned
# Hybrid PDFs: "textract" = Textract reads the scanned pages, Docling (OCR off) the text pages;
# "docling" = Docling with OCR on for the whole PDF. Textract errors fall back to "docling".
HYBRID_ROUTE = _env("HYBRID_ROUTE", "textract")
TEXTRACT_DPI = int(_env("TEXTRACT_DPI", "200"))          # scanned page rendered at this resolution
TEXTRACT_PARALLEL = int(_env("TEXTRACT_PARALLEL", "4"))  # pages sent to Textract at the same time
# Parallel conversion (parallel_convert.py): Docling page ranges on copies of the worker at the same time
FANOUT = _env("FANOUT", "true").lower() == "true"
FANOUT_PAGES = int(_env("FANOUT_PAGES", "5"))           # pages per part
FANOUT_MAX_PARTS = int(_env("FANOUT_MAX_PARTS", "4"))   # Lambdas converting one PDF at once (= warm pool)
FANOUT_PAGES_OCR = int(_env("FANOUT_PAGES_OCR", "1"))   # pages per part when Docling OCRs them (about 9 s a page)
# Fully scanned PDFs: "docling" = Docling with OCR (design default), "textract" = Textract for every page
SCANNED_ROUTE = _env("SCANNED_ROUTE", "docling")
FANOUT_HEDGE_S = float(_env("FANOUT_HEDGE_S", "10"))    # wait this long for slow copies, then convert here
WARM_OCR = _env("WARM_OCR", "true").lower() == "true"   # warm-up also loads the OCR models
PAGE_WINDOW = int(_env("PAGE_WINDOW", "5"))  # pages converted at a time; 0 = whole document
RECOVERY_RATIO = float(_env("RECOVERY_RATIO", "0.6"))

# Chunking
MAX_TOKENS = int(_env("MAX_TOKENS", "1000"))
OVERLAP_TOKENS = int(_env("OVERLAP_TOKENS", "100"))
TOKEN_ENCODING = _env("TOKEN_ENCODING", "cl100k_base")

# RAG: embeddings (Amazon Bedrock) and vector store (OpenSearch Serverless)
AWS_REGION = _env("AWS_REGION", "us-east-2")
OPENSEARCH_ENDPOINT = _env("OPENSEARCH_ENDPOINT", "")  # e.g. https://abc123.us-east-2.aoss.amazonaws.com
OPENSEARCH_INDEX = _env("OPENSEARCH_INDEX", "biomed-chunks")
EMBED_MODEL_ID = _env("EMBED_MODEL_ID", "amazon.titan-embed-text-v2:0")
EMBED_DIMENSIONS = int(_env("EMBED_DIMENSIONS", "1024"))
EMBED_WORKERS = int(_env("EMBED_WORKERS", "8"))  # parallel Bedrock calls per file

# Portal evidence (harnesslaw-prod-evidence): SQS -> evidence-worker
EVIDENCE_INDEX = _env("EVIDENCE_INDEX", "evidence-chunks")
# Vector store for search: "opensearch" (live) or "s3vectors" (trial, see vector_s3.py)
VECTOR_STORE = _env("VECTOR_STORE", "s3vectors")  # OpenSearch retired Dec 2026; "opensearch" only for old data
S3V_BUCKET = _env("S3V_BUCKET", "harnesslaw-evidence-vectors")
S3V_INDEX = _env("S3V_INDEX", "evidence-chunks")
MAX_FILE_MB = float(_env("MAX_FILE_MB", "100"))   # portal direct uploads allow 100 MB

# RAG answers: an LLM on Amazon Bedrock (Converse API) writes the answer from retrieved chunks
LLM_MODEL_ID = _env("LLM_MODEL_ID", "qwen.qwen3-235b-a22b-2507-v1:0")
LLM_MAX_TOKENS = int(_env("LLM_MAX_TOKENS", "1200"))

# rag-ask (portal "Ask your evidence"): limits and the "not found" guard
ASK_MAX_QUESTION_CHARS = int(_env("ASK_MAX_QUESTION_CHARS", "2000"))
ASK_DEFAULT_K = int(_env("ASK_DEFAULT_K", "6"))
ASK_MAX_K = int(_env("ASK_MAX_K", "12"))
ASK_MAX_USERS = int(_env("ASK_MAX_USERS", "500"))
# Chunks scoring below this are dropped before the LLM sees them (0 = off). Titan + cosinesimil
# scores are (1 + cosine) / 2, so unrelated text usually lands around 0.5-0.6; tune on real questions.
ASK_MIN_SCORE = float(_env("ASK_MIN_SCORE", "0"))
# Context manager + prompt assembler for rag-ask: "v1" = the original single search and fixed prompt,
# "v2" = scenario router -> context manager (per-criterion search, quality filter, duplicates, budget)
# -> prompt assembler. Switch with the Lambda environment variable; no deploy needed to go back.
ASK_CONTEXT = _env("ASK_CONTEXT", "v1")
ASK_EVIDENCE_BUDGET = int(_env("ASK_EVIDENCE_BUDGET", "10000"))   # tokens of evidence in one prompt
# The v2 linear pipeline (context_manager.py): retrieve N per search -> RRF merge -> re-rank -> fuse -> prune -> select.
# alpha and tau are set by eval/calibrate.py and recorded here with the version they were set for.
ASK_PIPELINE_VERSION = "linear-1"
ASK_CANDIDATES = int(_env("ASK_CANDIDATES", "30"))           # N: chunks fetched per search
RERANK_MODEL = _env("RERANK_MODEL", "")                      # "" = off (rank by cosine); amazon.rerank-v1:0 or cohere.rerank-v3-5:0
RERANK_REGION = _env("RERANK_REGION", "us-west-2")           # Bedrock Rerank is not offered in us-east-2
RERANK_ALPHA = float(_env("RERANK_ALPHA", "0.8"))            # final = alpha * rerank + (1 - alpha) * cosine
ASK_TAU = float(_env("ASK_TAU", "0"))                        # tau: drop chunks whose final score is below this (v2 only)


def relative_key(key, prefix):
    """'biomed-drug-research/pdf/a/b.pdf' with prefix 'biomed-drug-research/pdf/' -> 'a/b' (no extension)."""
    rel = key[len(prefix):]
    return rel.rsplit(".", 1)[0]
