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

### Context manager and prompt assembler (rag-ask, `ASK_CONTEXT`)

`rag-ask` has two paths. `v1` (default) is the original: one search, the fixed evidence prompt. `v2` adds the
scenario router (`src/scenario_router.py`, library in `src/scenarios/*.yaml`), the context manager
(`src/context_manager.py`: search per criterion, quality filter, duplicate removal, score floor, token budget)
and the prompt assembler (`src/prompt_assembler.py`, parts in `src/prompt_parts/`, each with a version).
The answer model and the rules text are the same in both. v2 responses carry a `context` block (scenario,
prompt parts and hash, what was dropped and why); logs carry the same, never the text.

Scenario tests (offline, also run by pytest):
```bash
python eval/run_scenarios.py
```
Compare v1 and v2 on a real case (your AWS login; prints to your terminal only):
```bash
python eval/run_scenarios.py --live --user-id <64-hex user id> --case <folder> --limit 5
```
Turn v2 on for rag-ask (keeps the other environment variables), and back with `v1`:
```bash
aws lambda get-function-configuration --function-name rag-ask --region us-east-2 --query Environment.Variables --output json > /tmp/env.json
python3 -c "import json;d=json.load(open('/tmp/env.json')) or {};d['ASK_CONTEXT']='v2';print(json.dumps({'Variables':d}))" > /tmp/env2.json
aws lambda update-function-configuration --function-name rag-ask --region us-east-2 --environment file:///tmp/env2.json
```
**The v2 linear pipeline** (`context_manager.gather`, one function per stage, always in this order):

| Stage | Function | Rule |
|---|---|---|
| 1 retrieve | `retrieve()` | question + one search per criterion (max 3); top `ASK_CANDIDATES` (30) each, inside the caller's scope; cos = (1 + cosine) / 2 |
| 2 merge | `merge_rrf()` | RRF(d) = sum 1 / (60 + rank); cos(d) = best cosine; keep the top 100 |
| 3 re-rank | `rerank()` | Bedrock Rerank, one call; if off or failing, r = cos (and the re-ranker is skipped for 10 minutes) |
| 4 fuse | `fuse()` | final = alpha * r + (1 - alpha) * cos, alpha = `RERANK_ALPHA` (0.8) |
| 5 prune | `prune()` | a junk, b final < `ASK_TAU`, c whole-file copies, d near-duplicates (Jaccard >= 0.90) |
| 6 select | `select()` | best final first; at most k (6) and `ASK_EVIDENCE_BUDGET` (10,000) tokens; never cuts a chunk |

The re-ranker is off until `RERANK_MODEL` is set (then v2 ranks by cosine, as before). Bedrock Rerank is not
offered in us-east-2, so it runs in `RERANK_REGION` (us-west-2): the question and the candidate chunk texts are sent
to that region for scoring. Nothing is stored there. Turning it on needs approval for that, then:
```bash
aws iam put-role-policy --role-name rag-ask-role --policy-name rag-ask-rerank --policy-document file://infra/iam/rag-ask-rerank-policy.json
aws bedrock-agent-runtime rerank --region us-west-2 --queries '[{"type":"TEXT","textQuery":{"text":"Which journals did she review for?"}}]' --sources '[{"type":"INLINE","inlineDocumentSource":{"type":"TEXT","textDocument":{"text":"Invitation to review a manuscript for Soft Robotics Letters."}}},{"type":"INLINE","inlineDocumentSource":{"type":"TEXT","textDocument":{"text":"Salary statement for 2024."}}}]' --reranking-configuration '{"type":"BEDROCK_RERANKING_MODEL","bedrockRerankingConfiguration":{"numberOfResults":2,"modelConfiguration":{"modelArn":"arn:aws:bedrock:us-west-2::foundation-model/amazon.rerank-v1:0"}}}'
```
Calibrate alpha and tau (fictional test set only; prints the values to set):
```bash
python eval/calibrate.py
python eval/calibrate.py --live --rerank-model amazon.rerank-v1:0 --rerank-region us-west-2 --out calibration.json
```
Then set `RERANK_MODEL`, `RERANK_REGION`, `RERANK_ALPHA` and `ASK_TAU` on rag-ask with the same three
environment commands as above. Without the re-ranker, keep `ASK_TAU=0`: tau is measured on the fused score.
`ASK_MIN_SCORE` is the v1 floor and is not used by v2.

Add a scenario: copy `src/scenarios/general.yaml`, set `id`, `criteria`, `profile_keywords`, `search_queries`
and `instructions`, add a case to `eval/scenarios/sample_cases.jsonl`, run the scenario tests.

Harness job (`evidence-worker`, `HARNESS_CONTEXT`): `v2` cleans each folder before the Harness model reads it
(`context_manager.clean_folder`): scrambled or non-text chunks are dropped, a file with nothing readable left is
listed as "text could not be read", and a file that repeats a fuller one in the folder is listed as "copy of
<file>" and read once. Default `v1` keeps today's behaviour. Compare both on one case from your laptop
(read-only in AWS; PDFs are saved locally, so use public, fictional or your own test cases only):
```bash
python eval/run_harness_local.py --owner <64-hex user id> --case <case folder> --limit 20
```
Turn it on: the same three commands as for rag-ask, with `--function-name evidence-worker` and `d['HARNESS_CONTEXT']='v2'`.

Harness model prompts (`src/prompt_assembler.py`, `harness_prompt()`): every call to the Harness model names its task
(read, classify, write) and the assembler builds the prompt from the same constants the training data used
(`article.STUDENT_PROMPT`, `evidence_document.CLASSIFY_PROMPT`, `harness_document.WRITER_PROMPT`). Each prompt is
versioned by a fingerprint of its text and checked against `TRAINED` (the v2 fingerprints): a mismatch is logged and
shown as `promptWarning` in the request status, and `tests/test_context_manager.py` fails, so a prompt edit is
always deliberate. After retraining on a changed prompt, update `TRAINED`. The bytes sent to the model are
unchanged (a test compares them with the training format), so this needs no switch.
