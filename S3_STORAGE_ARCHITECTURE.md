# S3 Storage Architecture

## Storage Provider Selection (`lib/evidence-blob-store.ts`)
- **Authoritative Provider:** **AWS S3** (`createS3Store` in `lib/integrations/providers.ts`) is selected automatically whenever any `HARNESS_S3_*` binding is configured (`preferS3 = true`), failing closed if S3 credentials are incomplete so new uploads never fall back to R2 accidentally.
- **Presigned Direct Uploads & Downloads:** `lib/storage/s3-presign.ts` + `/api/evidence/presign` (`app/api/evidence/presign/route.ts`) issue short-lived (60–900s, default 300s) SigV4 presigned PUT/GET URLs after verifying user session, `X-Harness-Account`, `sameOrigin`, case ownership, consent, file type, and 20 MB size limit.
- **Legacy R2 Compatibility:** Existing `quarantine/` and `users/` locators remain readable via `env.BUCKET` until migrated via `scripts/migrate-r2-to-s3.mjs`.

## Bucket & Key Layout
- **Buckets:** `harnesslaw-dev-evidence`, `harnesslaw-staging-evidence`, `harnesslaw-prod-evidence`
- **PII-Free Object Keys (`buildEvidenceObjectKey`):**
  - Original upload: `cases/{case_id}/evidence/{evidence_id}/versions/{version_id}/original`
  - Extracted text: `cases/{case_id}/evidence/{evidence_id}/versions/{version_id}/extracted/text.json`
  - Generated artifact: `cases/{case_id}/generated/{artifact_id}/document.pdf`

## Security Controls
- Public access completely blocked (`BlockPublicAcls`, `BlockPublicPolicy`, `IgnorePublicAcls`, `RestrictPublicBuckets`).
- Versioning enabled (`s3_version` pinned in `evidence_objects.metadata_json`).
- Server-side encryption via SSE-KMS (`EvidenceKmsKey` with key rotation enabled).
- SHA-256 verification on upload and download (`x-amz-meta-sha256` & `x-amz-checksum-sha256`).
