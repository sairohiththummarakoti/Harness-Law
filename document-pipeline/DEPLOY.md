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
