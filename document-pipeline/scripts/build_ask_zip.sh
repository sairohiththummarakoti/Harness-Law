#!/usr/bin/env bash
# Builds the rag-ask Lambda zip (python3.12, x86_64). boto3 is already in the Lambda runtime.
# Usage: bash scripts/build_ask_zip.sh   ->  ../rag-ask.zip
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf build/ask && mkdir -p build/ask
pip install --quiet --target build/ask \
  --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 --only-binary=:all: \
  "opensearch-py>=2.4,<4" requests "boto3>=1.40"    # boto3: S3 Vectors client (newer than the runtime's)
cp src/ask_api.py src/rag_answer.py src/rag_store.py src/settings.py src/vector_s3.py build/ask/
(cd build/ask && rm -f ../../../rag-ask.zip && zip -qr ../../../rag-ask.zip . -x "*.pyc" "*/__pycache__/*")
echo "built $(cd .. && pwd)/rag-ask.zip"
