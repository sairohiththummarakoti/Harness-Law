#!/usr/bin/env bash
# Builds the rag-indexer Lambda zip (python3.12, x86_64). boto3 is already in the Lambda runtime.
# Usage: bash scripts/build_indexer_zip.sh   ->  ../rag-indexer.zip
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf build/indexer && mkdir -p build/indexer
pip install --quiet --target build/indexer \
  --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 --only-binary=:all: \
  "opensearch-py>=2.4,<4" requests
cp src/indexer.py src/rag_store.py src/settings.py build/indexer/
(cd build/indexer && rm -f ../../../rag-indexer.zip && zip -qr ../../../rag-indexer.zip . -x "*.pyc" "*/__pycache__/*")
echo "built $(cd .. && pwd)/rag-indexer.zip"
