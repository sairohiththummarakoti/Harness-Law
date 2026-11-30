# System Architecture

```mermaid
flowchart LR
  Browser["Browser (Next.js 16 / React 19)"] -->|"HTTPS"| CF["Cloudflare DNS / CDN / WAF"]
  CF --> Worker["Cloudflare Worker (Vinext)"]
  Worker -->|"SQL"| D1["Cloudflare D1 (24 Tables)"]
  Worker -->|"Presigned PUT/GET & Server Put"| S3["AWS S3 (harnesslaw-{env}-evidence, SSE-KMS)"]
  Worker -->|"Legacy R2 Reads"| R2["Cloudflare R2"]
  S3 -->|"s3:ObjectCreated:*"| SQS["AWS SQS (+ DLQ)"]
  SQS --> ECS["AWS ECS Fargate Worker"]
  ECS -->|"Extracted Text / Artifacts"| S3
  ECS -->|"Signed Callback (HARNESS_WORKER_SECRET)"| Worker
  ECS -->|"Logs & Alarms"| CW["AWS CloudWatch"]
  Worker -->|"OAuth / Auth"| Auth["Firebase Auth / Google GIS / Apple / MS"]
  Worker -->|"Drive PKCE OAuth"| Drives["Google Drive / OneDrive"]
```

## Key Design Principles
- **Multi-Tenant Isolation:** Every D1 query scopes by `owner_id` / `user_id`, and every state-changing endpoint enforces `getAppUser()`, `matchesExpectedAccount()`, and `sameOrigin()`.
- **Asynchronous Heavy Processing:** Cloudflare Workers never run OCR or heavy malware scanning inline; S3 events trigger SQS -> ECS Fargate -> `/api/evidence/processing`.
- **Human-in-the-Loop:** AI analysis and local form suggestions never auto-confirm facts, legal conclusions, or official forms.
