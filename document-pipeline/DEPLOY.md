# Deployment

All commands: AWS CLI v2, region `us-east-2`, profile with access to account 802651590851.

## 0. GitHub Actions CI/CD (`.github/workflows/document-pipeline-aws.yml`)

- **Pull requests** touching `document-pipeline/**`: run all unit tests (`pytest tests/`).
- **Push to `main`** (or a manual run): unit tests, then build `docker/Dockerfile` (the build runs
  `tests/selftest_build.py`), push to ECR (`docling-lambda`, tagged `latest` and the commit SHA),
  update `pdf-to-text` and `docling-chunker`, and rebuild/update `rag-indexer` if it exists.
- **AWS access is OIDC only**: GitHub gets short-lived credentials per run; no access keys are stored.

One-time AWS setup (needs IAM permissions in account 802651590851):

```bash
# 1. Trust GitHub's OIDC provider
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com

# 2. Deploy role: only the main branch of sairohiththummarakoti/Harness-Law can assume it
aws iam create-role --role-name github-actions-document-pipeline \
  --assume-role-policy-document file://infra/iam/github-deploy-trust.json
aws iam put-role-policy --role-name github-actions-document-pipeline \
  --policy-name deploy-document-pipeline --policy-document file://infra/iam/github-deploy-policy.json
```

Then, in GitHub → Harness-Law → Settings → Secrets and variables → Actions, add the secret
`AWS_ROLE_ARN` = `arn:aws:iam::802651590851:role/github-actions-document-pipeline`.

Optional repository variables (defaults shown): `AWS_REGION` (`us-east-2`), `ECR_REPOSITORY`
(`docling-lambda`), `PDF_TO_TEXT_LAMBDA` (`pdf-to-text`), `CHUNKER_LAMBDA` (`docling-chunker`),
`INDEXER_LAMBDA` (`rag-indexer`).

To roll back, point a Lambda at an earlier image tag (a commit SHA):
`aws lambda update-function-code --function-name pdf-to-text --image-uri 802651590851.dkr.ecr.us-east-2.amazonaws.com/docling-lambda:<sha>`

## 1. Build the image (CodeBuild)

```bash
cd document-pipeline
zip -r ../document-pipeline.zip . -x "*.pyc" "*/__pycache__/*" ".DS_Store"
aws s3 cp ../document-pipeline.zip s3://aiharness/build/document-pipeline.zip
aws codebuild update-project --name docling-image-build \
  --source type=S3,location=aiharness/build/document-pipeline.zip,buildspec=buildspec.yml
aws codebuild start-build --project-name docling-image-build
```

The build fails if `tests/selftest_build.py` fails.

## 2. Update / create the Lambdas

```bash
IMAGE=802651590851.dkr.ecr.us-east-2.amazonaws.com/docling-lambda:latest
ROLE=arn:aws:iam::802651590851:role/pdf-to-text-lambda-role

# pdf-to-text (exists)
aws lambda update-function-code --function-name pdf-to-text --image-uri $IMAGE
aws lambda wait function-updated-v2 --function-name pdf-to-text
aws lambda update-function-configuration --function-name pdf-to-text \
  --environment "Variables={ROOT_PREFIX=biomed-drug-research/,DOCLING_LOW_MEMORY=true}"
aws lambda wait function-updated-v2 --function-name pdf-to-text

# docling-chunker (first time only)
aws lambda create-function --function-name docling-chunker --package-type Image \
  --code ImageUri=$IMAGE --image-config Command=chunker.handler \
  --role $ROLE --memory-size 2048 --timeout 300 \
  --environment "Variables={ROOT_PREFIX=biomed-drug-research/}"
aws lambda add-permission --function-name docling-chunker --statement-id s3-aiharness-invoke \
  --action lambda:InvokeFunction --principal s3.amazonaws.com \
  --source-arn arn:aws:s3:::aiharness --source-account 802651590851

# docling-chunker (later updates)
aws lambda update-function-code --function-name docling-chunker --image-uri $IMAGE
```

## 3. S3 triggers

`put-bucket-notification-configuration` **replaces** all notifications on the bucket.
Check the current ones first and keep any that belong to other teams:

```bash
aws s3api get-bucket-notification-configuration --bucket aiharness
aws s3api put-bucket-notification-configuration --bucket aiharness \
  --notification-configuration file://infra/s3-notification.json
```

## 4. Test

```bash
aws s3 cp tests/data/citation_table.pdf s3://aiharness/biomed-drug-research/pdf/selftest/citation_table.pdf
# about a minute later:
aws s3 ls s3://aiharness/biomed-drug-research/ --recursive | grep selftest
```

## 5. RAG: OpenSearch Serverless + rag-indexer

**a. Collection (console, once).** OpenSearch Service → Serverless → Collections → Create collection →
NextGen *Express create*, type **Vector search**, name `harness-rag`, region us-east-2.
Express create sets up the encryption, network and data access policies. Note the collection
**endpoint** and **ID**.

**b. Data access policy.** Let the Lambda role (and your console role) use the index. Fill in
`CONSOLE_ROLE_ARN` in `infra/opensearch-data-access-policy.json`, then:

```bash
aws opensearchserverless create-access-policy --name harness-rag-pipeline --type data \
  --policy file://infra/opensearch-data-access-policy.json
```

**c. IAM for the Lambda role** (replace `COLLECTION_ID` in the file first):

```bash
aws iam put-role-policy --role-name pdf-to-text-lambda-role --policy-name rag-indexer \
  --policy-document file://infra/iam/indexer-policy.json
```

**d. The Lambda:**

```bash
bash scripts/build_indexer_zip.sh          # -> ../rag-indexer.zip
aws lambda create-function --function-name rag-indexer --runtime python3.12 \
  --handler indexer.handler --zip-file fileb://../rag-indexer.zip --role $ROLE \
  --memory-size 512 --timeout 300 \
  --environment "Variables={ROOT_PREFIX=biomed-drug-research/,OPENSEARCH_ENDPOINT=https://<id>.us-east-2.aoss.amazonaws.com}"
aws lambda add-permission --function-name rag-indexer --statement-id s3-aiharness-invoke \
  --action lambda:InvokeFunction --principal s3.amazonaws.com \
  --source-arn arn:aws:s3:::aiharness --source-account 802651590851
```

**e. Trigger:** apply `infra/s3-notification.json` (step 3; it now has three triggers).

**f. Index existing chunk files** (the trigger only sees new uploads):

```bash
aws s3 cp s3://aiharness/biomed-drug-research/chunks/ s3://aiharness/biomed-drug-research/chunks/ \
  --recursive --metadata-directive REPLACE
```

**g. Ask** (needs `pip install boto3 "botocore[crt]" opensearch-py requests`; `botocore[crt]` is needed for
`aws login` credentials):

```bash
export OPENSEARCH_ENDPOINT=https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws
python3 scripts/ask.py "your question"            # top chunks
python3 scripts/ask.py "your question" --answer   # LLM answer with citations
```

## 6. Portal evidence: evidence-worker (harnesslaw-prod-evidence)

```bash
ROLE=arn:aws:iam::802651590851:role/pdf-to-text-lambda-role
IMAGE=802651590851.dkr.ecr.us-east-2.amazonaws.com/docling-lambda:latest
Q=https://sqs.us-east-2.amazonaws.com/802651590851/harnesslaw-prod-evidence-jobs

# a. permissions: bucket users/*, KMS key, queue (Bedrock + OpenSearch come from the rag-indexer policy)
aws iam put-role-policy --role-name pdf-to-text-lambda-role --policy-name evidence-worker \
  --policy-document file://infra/iam/evidence-worker-policy.json

# b. the Lambda (same image, worker handler)
aws lambda create-function --function-name evidence-worker --package-type Image \
  --code ImageUri=$IMAGE --image-config Command=worker.handler --role $ROLE \
  --memory-size 3008 --timeout 900 --ephemeral-storage Size=2048 \
  --environment "Variables={OPENSEARCH_ENDPOINT=https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws,EVIDENCE_INDEX=evidence-chunks}"

# c. queue visibility timeout must be >= the Lambda timeout (900 s); use 1 hour
aws sqs set-queue-attributes --queue-url $Q --attributes VisibilityTimeout=3600

# d. connect the queue: one message at a time, at most 5 workers, partial batch failures
aws lambda create-event-source-mapping --function-name evidence-worker \
  --event-source-arn arn:aws:sqs:us-east-2:802651590851:harnesslaw-prod-evidence-jobs \
  --batch-size 1 --scaling-config MaximumConcurrency=5 --function-response-types ReportBatchItemFailures
```

Check a file's status: `aws s3api get-object-tagging --bucket harnesslaw-prod-evidence --key "<upload key>"`.

Derived files go to `.../files/<folder_id>/derived/upload-<hash>/` (one folder per upload: the portal's
`<folder_id>` is shared by every file in an evidence folder). Each upload's chunks are keyed by its own
`<hash>`, which is also the portal document ID (`upload-<hash>`).

## 7. Portal chat: rag-ask ("Ask your evidence")

The portal server (Cloudflare) calls `rag-ask` with SigV4-signed `lambda:InvokeFunction`. The portal decides
the scope from the signed-in session (applicant = self, admin/owner = self or everyone); `rag-ask` enforces it
as a k-NN pre-filter on `user_id` (sha256 of the portal user ID, the same hash as the S3 `users/<id>/` folder).

```bash
cd document-pipeline

# a. role: Titan + Qwen on Bedrock, the RAG collection, logs
aws iam create-role --role-name rag-ask-role --assume-role-policy-document file://infra/iam/lambda-trust.json
aws iam put-role-policy --role-name rag-ask-role --policy-name rag-ask --policy-document file://infra/iam/rag-ask-policy.json

# b. OpenSearch: read-only on the evidence index
aws opensearchserverless create-access-policy --type data --name rag-ask-read \
  --policy file://infra/opensearch-rag-ask-read-policy.json

# c. the Lambda (zip, no Docling)
bash scripts/build_ask_zip.sh
aws lambda create-function --function-name rag-ask --runtime python3.12 --handler ask_api.handler \
  --zip-file fileb://../rag-ask.zip --role arn:aws:iam::802651590851:role/rag-ask-role \
  --memory-size 512 --timeout 60 \
  --environment "Variables={OPENSEARCH_ENDPOINT=https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws,EVIDENCE_INDEX=evidence-chunks}"

# d. let the portal's IAM user invoke it (the user whose keys are in HARNESS_S3_* or HARNESS_RAG_*)
aws iam put-user-policy --user-name <portal-iam-user> --policy-name invoke-rag-ask \
  --policy-document file://infra/iam/portal-invoke-rag-ask-policy.json

# e. test like the portal does
aws lambda invoke --function-name rag-ask --cli-binary-format raw-in-base64-out \
  --payload '{"question":"What is this document about?","scope":{"all":true},"actor":{"role":"owner"}}' out.json && cat out.json
```

Portal settings (Cloudflare secrets): nothing new is required when the `HARNESS_S3_*` IAM user is allowed to invoke
`rag-ask`. Optional: `HARNESS_RAG_FUNCTION` (default `rag-ask`), `HARNESS_RAG_REGION`, and separate keys
`HARNESS_RAG_ACCESS_KEY_ID` / `HARNESS_RAG_SECRET_ACCESS_KEY` / `HARNESS_RAG_SESSION_TOKEN`.
Optional Lambda setting `ASK_MIN_SCORE` (e.g. `0.6`) drops weak matches so off-topic questions get "not found".

Logs (`/aws/lambda/rag-ask`) hold the first 12 characters of the hashed user ID, role, scope size, folder,
and counts; never the question or document text. Filter one user: `aws logs filter-log-events
--log-group-name /aws/lambda/rag-ask --filter-pattern '"actor=<first 12 chars>"'`.

## Harness document from a portal folder

In the portal, a folder's menu (or the button inside an open folder) has **Create Harness document**.
It writes `users/<owner>/harness-requests/<id>.json`; the users/ notification brings it to evidence-worker,
which runs `src/harness_job.py`: per document, the Harness model (Bedrock imported model) reads it as a scholarly
article; anything else is sorted to its EB-1A criterion by `HARNESS_CLASSIFIER` (default: the RAG model,
`LLM_MODEL_ID`). The PDF (`distill/evidence_document.py`) has one section per criterion found, with its own
heading, and lands on the portal's Harness document page. Applicant name = Your profile -> Full name.

One-time setup (evidence-worker):

```bash
export AWS_PROFILE=harness REGION=us-east-2
ARN=$(aws bedrock list-imported-models --region $REGION --query "modelSummaries[?modelName=='harness-model-v1'].modelArn" --output text)
ROLE=$(aws lambda get-function-configuration --function-name evidence-worker --region $REGION --query Role --output text | awk -F/ '{print $NF}')
aws iam put-role-policy --role-name "$ROLE" --policy-name HarnessDocumentModels --policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream"],"Resource":"*"}]}'
# add HARNESS_MODEL_ARN and keep the existing environment variables
aws lambda get-function-configuration --function-name evidence-worker --region $REGION --query 'Environment.Variables' > /tmp/env.json
python3 -c "import json,sys; v=json.load(open('/tmp/env.json')) or {}; v['HARNESS_MODEL_ARN']=sys.argv[1]; json.dump({'Variables':v},open('/tmp/env.json','w'))" "$ARN"
aws lambda update-function-configuration --function-name evidence-worker --region $REGION --environment file:///tmp/env.json --query '[Timeout,Environment.Variables.HARNESS_MODEL_ARN]'
```

Defaults are Harness model only: no Ergo fallback (`HARNESS_TEACHER=none`; a record that fails the checks is
listed as "could not be read") and paragraphs built by code from the record (`HARNESS_WRITER=plain`). Set either
to a Bedrock model ID (e.g. `us.amazon.ergo-1.0`) to bring Ergo back. Also `HARNESS_WORKERS` (8), `OPENALEX_API_KEY`.

Keep the Harness model loaded (Bedrock unloads an idle imported model; loading again takes 2-3 minutes).
A ping every 4 minutes during working hours (cron in UTC: 03:00-17:59 = 08:30-23:29 IST). Bedrock bills an
imported model per 5-minute window while it is loaded, so the schedule sets the cost: check the model's CMUs with
`aws bedrock get-imported-model --model-identifier harness-model-v1` and the per-CMU rate on the Bedrock pricing page.

```bash
FN=$(aws lambda get-function --function-name evidence-worker --region $REGION --query Configuration.FunctionArn --output text)
RULE=$(aws events put-rule --name harness-model-warm --region $REGION --schedule-expression "cron(0/4 3-17 * * ? *)" --query RuleArn --output text)
aws lambda add-permission --function-name evidence-worker --region $REGION --statement-id harness-model-warm \
  --action lambda:InvokeFunction --principal events.amazonaws.com --source-arn "$RULE"
aws events put-targets --rule harness-model-warm --region $REGION --targets "Id=warm,Arn=$FN,Input='{\"warm_harness\":true}'"
# stop it: aws events disable-rule --name harness-model-warm --region $REGION
```

### Harness model v2 (one model, no Ergo / Qwen 235B at runtime)

1. Data (Mac, public papers + fictional documents only): `python distill/make_v2_data.py write`, `synth`, `classify`,
   then `build` -> `distill/out/v2/data/`.
2. Train on Kaggle with `distill/train/harness-kaggle-v2.ipynb` (dataset `harness-data-v2`), import
   `harness-model-v2/` like v1.
3. Switch the worker: `HARNESS_MODEL_ARN=<v2 ARN>`, `HARNESS_CLASSIFIER=harness`, `HARNESS_WRITER=harness`.
