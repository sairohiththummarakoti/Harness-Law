# AWS Infrastructure

The AWS evidence storage and asynchronous document processing stack is defined in [cloudformation-evidence-pipeline.yaml](infra/aws/cloudformation-evidence-pipeline.yaml).

## Resources Provisioned per Environment (`dev` | `staging` | `prod`)
1. **KMS Key (`EvidenceKmsKey`):** Customer-managed KMS key with automatic rotation for S3 and SQS encryption.
2. **S3 Bucket (`harnesslaw-{env}-evidence`):** Versioned, SSE-KMS encrypted, public access blocked, emitting `s3:ObjectCreated:*` events under `cases/` to SQS.
3. **SQS Queues (`harnesslaw-{env}-evidence-jobs` & `-dlq`):** 5-minute visibility timeout, 5 max receives before dead-lettering.
4. **ECS Fargate (`harnesslaw-{env}-processing`):** Task definition (`512` CPU / `1024` MiB) with least-privilege `WorkerTaskRole` (`s3:GetObject*`, `s3:PutObject`, `s3:HeadObject` on `cases/*` + SQS consume + KMS decrypt).
5. **CloudWatch:** Log group (`/harnesslaw/{env}/evidence-worker`, 90-day retention) and DLQ alarm (`DlqAlarm`).

## Deployment Command
```bash
aws cloudformation deploy \
  --template-file infra/aws/cloudformation-evidence-pipeline.yaml \
  --stack-name harnesslaw-dev-evidence \
  --parameter-overrides Environment=dev \
  --capabilities CAPABILITY_IAM
```
