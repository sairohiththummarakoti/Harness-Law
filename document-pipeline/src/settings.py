"""All runtime settings, read from Lambda environment variables.

S3 layout (bucket aiharness, under ROOT_PREFIX):
    pdf/     input PDFs (uploads land here)
    txt/     readable markdown text, one .txt per PDF
    json/    Docling document JSON, one .json per PDF (input for chunking)
    chunks/  chunks, one .jsonl per PDF (one chunk per line)
    failed/  a small JSON record for every document that failed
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
PAGE_WINDOW = int(_env("PAGE_WINDOW", "5"))  # pages converted at a time; 0 = whole document
RECOVERY_RATIO = float(_env("RECOVERY_RATIO", "0.6"))

# Chunking
MAX_TOKENS = int(_env("MAX_TOKENS", "1000"))
OVERLAP_TOKENS = int(_env("OVERLAP_TOKENS", "100"))
TOKEN_ENCODING = _env("TOKEN_ENCODING", "cl100k_base")


def relative_key(key, prefix):
    """'biomed-drug-research/pdf/a/b.pdf' with prefix 'biomed-drug-research/pdf/' -> 'a/b' (no extension)."""
    rel = key[len(prefix):]
    return rel.rsplit(".", 1)[0]
