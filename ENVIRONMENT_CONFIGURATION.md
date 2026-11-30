# Environment Configuration

Never commit actual secrets to `.dev.vars`, `.devcontainer/`, or documentation.

## Required Environment Variables by Environment (`dev` | `staging` | `prod`)

| Variable | Purpose |
|---|---|
| `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID` | Email/password & Firebase social OAuth |
| `HARNESS_GOOGLE_CLIENT_ID` | Google Identity Services sign-in |
| `HARNESS_TURNSTILE_SITE_KEY`, `HARNESS_TURNSTILE_SECRET_KEY` | Cloudflare Turnstile bot protection |
| `HARNESS_TERMS_VERSION`, `HARNESS_PRIVACY_VERSION` | Recorded legal policy versions |
| `HARNESS_MAIL_MODE`, `HARNESS_MAIL_FROM`, `HARNESS_MAIL_API_URL`, `HARNESS_MAIL_API_KEY` | Transactional verification/reset email delivery |
| `HARNESS_ADMIN_OWNER_EMAIL` | One-time owner bootstrap email for `/admin` |
| `HARNESS_S3_BUCKET`, `HARNESS_S3_REGION`, `HARNESS_S3_ACCESS_KEY_ID`, `HARNESS_S3_SECRET_ACCESS_KEY` | Authoritative AWS S3 evidence storage (`harnesslaw-{env}-evidence`) |
| `HARNESS_DRIVE_TOKEN_SECRET` | ≥ 32-char AES-GCM encryption key for Cloud Drive OAuth tokens |
| `HARNESS_DRIVE_GOOGLE_CLIENT_ID`, `HARNESS_DRIVE_GOOGLE_CLIENT_SECRET` | Google Drive PKCE OAuth |
| `HARNESS_DRIVE_MICROSOFT_CLIENT_ID`, `HARNESS_DRIVE_MICROSOFT_CLIENT_SECRET` | Microsoft OneDrive PKCE OAuth |
| `OPENAI_API_KEY`, `HARNESS_MODEL`, `HARNESS_WORKER_SECRET` | AI evidence analysis & worker authentication |
