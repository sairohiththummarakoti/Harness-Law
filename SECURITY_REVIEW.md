# Security Review

## Controls Verified
1. **Authentication & Session Isolation:**
   - `HttpOnly`, `SameSite=Lax`, `__Host-` prefixed cookies (`__Host-harness_password_session`, `__Host-harness_oauth_session`, `__Host-harness_session`).
   - Tab-mismatch protection via `X-Harness-Account` (`matchesExpectedAccount`) across `/api/case`, `/api/evidence`, `/api/evidence/presign`, `/api/drives/*`, `/api/admin/*`, and `/v1/*`.
   - Rate limiting on auth endpoints (`auth_rate_limits`) + Cloudflare Turnstile verification.
2. **Storage & Presigned URLs:**
   - AWS S3 buckets block all public access, enforce SSE-KMS encryption and versioning, and use PII-free keys (`cases/{caseId}/evidence/{evidenceId}/versions/{versionId}/original`).
   - Presigned PUT/GET URLs are short-lived (capped 60–900s, default 300s) and issued only after checking ownership, consent, file type, and 20 MB size bounds.
   - Uploads stay in `quarantined` / `needs_attention` until explicit processing transitions via `HARNESS_WORKER_SECRET` (constant-time bearer verification).
3. **OAuth Token Encryption:**
   - Cloud Drive PKCE OAuth tokens and page cursors are encrypted with AES-GCM (`HARNESS_DRIVE_TOKEN_SECRET`, ≥ 32 chars) in `cloud_drive_connections`.
   - Legacy `connected_drives` plaintext tokens are cleared by migration `0010_thankful_midnight.sql` and `/api/drives/token` returns `410 Gone`.
4. **Privacy & Analytics:**
   - `/api/analytics` honors `DNT: 1` and `Sec-GPC: 1`, never logs raw IP addresses or document contents, and bounds retention to 90 days.
   - Admin owner is bound once by verified `userId` + `provider` (`admin_owner`), with all membership changes logged to `admin_audit`.
