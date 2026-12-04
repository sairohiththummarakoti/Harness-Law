"""Deletes the evidence RAG index so every portal file can be re-indexed cleanly.

Use once after the per-upload file_id change (chunks used to be keyed by the shared folder ID).
evidence-worker recreates the index on the next upload. Usage:
    OPENSEARCH_ENDPOINT=https://<id>.us-east-2.aoss.amazonaws.com python3 scripts/reset_evidence_index.py --yes
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import rag_store  # noqa: E402
import settings  # noqa: E402

if "--yes" not in sys.argv:
    sys.exit(f"This deletes index '{settings.EVIDENCE_INDEX}'. Re-run with --yes to confirm.")
client = rag_store.client()
if client.indices.exists(index=settings.EVIDENCE_INDEX):
    client.indices.delete(index=settings.EVIDENCE_INDEX)
    print(f"deleted {settings.EVIDENCE_INDEX}")
else:
    print(f"{settings.EVIDENCE_INDEX} does not exist")
