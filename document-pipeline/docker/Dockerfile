# One image, several Lambda functions (handler set with --image-config):
#   pdf-to-text      pdf_to_text.handler  (default; aiharness test pipeline)
#   docling-chunker  chunker.handler      (aiharness test pipeline)
#   evidence-worker  worker.handler       (portal uploads: SQS -> Docling -> chunks -> RAG;
#                                          Harness document requests from the portal)
FROM public.ecr.aws/lambda/python:3.12

# CPU-only PyTorch (Lambda has no GPU). Versions pinned to the tested setup.
RUN pip install --no-cache-dir torch==2.15.0 torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir \
      docling==2.154.0 docling-core==2.108.0 docling-ibm-models==4.0.5 \
      tiktoken pdfplumber pymupdf==2.2 boto3 "opensearch-py>=2.4,<4" requests fpdf2

# Bake Docling's models and the tokenizer into the image: Lambda can only
# write to /tmp, and nothing should be downloaded at run time.
ENV DOCLING_ARTIFACTS=/opt/models TIKTOKEN_CACHE_DIR=/opt/tiktoken
RUN docling-tools models download -o /opt/models \
 && python -c "import tiktoken; tiktoken.get_encoding('cl100k_base')"

ENV HOME=/tmp HF_HOME=/tmp/hf XDG_CACHE_HOME=/tmp/cache OMP_NUM_THREADS=4

COPY src/ ${LAMBDA_TASK_ROOT}/
# Harness document from a portal folder (src/harness_job.py) reuses the distill code
COPY distill/article.py distill/labels.py distill/make_pairs.py distill/harness_document.py distill/evidence_document.py ${LAMBDA_TASK_ROOT}/

# Build fails if conversion or chunking loses content.
COPY tests/ /opt/tests/
RUN AWS_DEFAULT_REGION=us-east-2 python /opt/tests/selftest_build.py

CMD ["pdf_to_text.handler"]
