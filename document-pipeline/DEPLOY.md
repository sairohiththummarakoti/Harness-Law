# Deployment

All commands: AWS CLI v2, region `us-east-2`, profile with access to account 802651590851.

## 0. GitHub Actions CI/CD (`.github/workflows/document-pipeline-aws.yml`)

- Pull requests touching `document-pipeline/**` automatically run `pytest tests/test_pipeline.py`.
- Pushes to `main` touching `document-pipeline/**` run the unit tests, build `docker/Dockerfile` (which runs `tests/selftest_build.py`), push to Amazon ECR (`docling-lambda`), and update both `pdf-to-text` and `docling-chunker` Lambdas.
- Configure repository secrets (OIDC recommended):
  - `AWS_ROLE_ARN` (IAM role trusted by `token.actions.githubusercontent.com` for `repo:sairohiththummarakoti/Harness-Law:*` with ECR push + `lambda:UpdateFunctionCode` / `lambda:GetFunction` / `lambda:GetFunctionConfiguration` on `pdf-to-text` and `docling-chunker`), **or** fallback `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
- Optional repository variables (defaults shown): `AWS_REGION` (`us-east-2`), `ECR_REPOSITORY` (`docling-lambda`), `PDF_TO_TEXT_LAMBDA` (`pdf-to-text`), `CHUNKER_LAMBDA` (`docling-chunker`).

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
