import os

# Most RAG tests exercise the OpenSearch code path with a fake client; S3 Vectors tests
# switch to it explicitly. Production default is s3vectors (src/settings.py).
os.environ.setdefault("VECTOR_STORE", "opensearch")
