# Harness Law — Project Implementation Audit

**Audit Date:** 2026-11-30  
**Scope:** Read-only repository audit (no existing source files modified).  
**Verification Snapshot:**
- `npm run typecheck` (`tsc --noEmit`): **Passed** (exit code `0`)
- `npm test` (`node --experimental-strip-types --test tests/*.test.ts`): **415 passed, 1 failed, 0 skipped** (416 total across 43 test files)

---

## 1. Repository & Architecture Overview

- **Framework & Bundling:** Next.js 16 App Router (`app/`) + React 19 + TypeScript, compiled via **Vinext** (`vinext`) and Vite (`@cloudflare/vite-plugin`) into a **Cloudflare Worker** (`worker/index.ts`, `vite.config.ts`, `.openai/hosting.json`).
- **Cloudflare Bindings:**
  - `DB` (Cloudflare D1 `site-creator-d1`)
  - `BUCKET` (Cloudflare R2 `site-creator-r2`)
  - `EMAIL` (`send_email` binding for local/worker email delivery)
  - `CONNECTORS` (request-scoped service binding in dev / hosted runtime via `runWithConnectorBinding` in `worker/index.ts`)
  - `scheduled()` Worker handler invoking `scheduledIntegrationJobs(env)` (`lib/integrations/runtime.ts`)
- **Database Schema & ORM:** Drizzle ORM (`db/schema.ts`, `drizzle-orm/sqlite-core`) with SQL migrations `0000` through `0011` in `drizzle/`.

---

## 2. Feature Implementation Matrix

| Feature Area | Frontend Entry / Components | Backend API / Module | Storage / External Deps | Status |
|---|---|---|---|---|
| **Public Marketing & Legal Pages** | `app/page.tsx`, `app/how-it-works/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`, `components/eb1a-guide.tsx` | `/api/uscis-guidance` | D1 (`uscis_source_snapshots`) | **Implemented** |
| **Email / Password Auth** | `app/signin/page.tsx`, `app/signup/page.tsx`, `app/auth-entry.tsx`, `app/auth-form.tsx`, `app/verify-email/`, `app/forgot-password/`, `app/reset-password/`, `app/confirm-email-change/` | `/api/auth/email/[action]` (`lib/auth/email-password.ts`, `lib/auth/firebase.ts`) | D1 (`password_accounts`, `email_challenges`, `password_sessions`, `auth_rate_limits`), Firebase Identity Toolkit, Turnstile, `EMAIL` | **Implemented** (1 E2E test stale — see §4) |
| **Google Sign-In (GIS)** | `app/google-signin.tsx`, `app/oauth-providers.tsx` | `/api/auth/google` (`lib/auth/google.ts`, `lib/auth/verify.ts`) | D1 (`auth_challenges`, `auth_sessions`), `HARNESS_GOOGLE_CLIENT_ID`, Google `gsi/client` | **Implemented** (requires Authorized JS Origin in Google Cloud Console for local origin) |
| **Firebase Social OAuth (Google/Apple/MS)** | `app/oauth-providers.tsx` (when `googleEnabled=false`) | `/api/auth/oauth/[provider]`, `/api/auth/oauth/callback` (`lib/auth/oauth.ts`) | D1 (`password_accounts`, `password_sessions`), `FIREBASE_API_KEY` | **Implemented** (Apple/MS buttons not exposed in UI; requires Firebase provider setup) |
| **ChatGPT / Connector Auth** | `app/oauth-providers.tsx` | `/api/auth/chatgpt`, `app/chatgpt-auth.ts` | Platform proxy headers (`oai-authenticated-user-*`) | **Platform-only** (no local `/signin-with-chatgpt` route) |
| **Storage Consent Gate** | `app/signup/consent/page.tsx` | `/api/account/consent` (`lib/account-consent.ts`) | D1 (`account_storage_consents`) | **Implemented** |
| **4-Step Intake & Evidence Setup** | `app/onboarding/page.tsx`, `app/onboarding/setup.tsx`, `app/evidence-setup/page.tsx` | `/api/case`, `/api/onboarding/evidence`, `lib/intake-entry.ts` | D1 (`account_intake_entries`, `cases`) | **Implemented** |
| **EB-1A Workspace & Sample Mode** | `app/workspace/page.tsx`, `app/workspace.tsx`, `components/workspace-help.tsx`, `components/workspace-account-menu.tsx` | `/api/case` (`lib/api.ts`, `lib/model.ts`) | D1 (`cases` with optimistic `revision` CAS) | **Implemented** |
| **Evidence Library (Upload/Download/Delete/Folders)** | `components/evidence-drive.tsx`, `components/evidence-library-context.tsx`, `app/evidence-organizer/page.tsx` | `/api/evidence` (`lib/evidence-storage.ts`, `lib/evidence-repository.ts`, `lib/evidence-d1.ts`, `lib/evidence-deletion.ts`) | R2 (`env.BUCKET`), D1 (`evidence_objects`, `evidence_deletions`) | **Implemented** (quarantine-only; no live AV scan) |
| **Client-Side Form Import** | `components/file-form-import.tsx` | Web Worker `lib/form-import.worker.ts` (`lib/form-import-*.ts`) | In-browser `pdfjs-dist`, `fflate` | **Implemented** |
| **Cloud Drive Connections (PKCE OAuth)** | `app/drive-connect.tsx`, `lib/drive-client.ts` | `/api/drives`, `/api/drives/config`, `/api/drives/connect`, `/api/drives/callback`, `/api/drives/browse`, `/api/drives/import` (`lib/drives/*`) | D1 (`cloud_drive_connections`, `cloud_drive_authorizations`), `HARNESS_DRIVE_*` | **Partially configured** (Dropbox removed from backend `lib/drives/config.ts`; needs provider OAuth env vars & 32+ char `HARNESS_DRIVE_TOKEN_SECRET`) |
| **Account Management** | `app/account/page.tsx` (redirects to `/workspace?view=account`), `app/account/settings.tsx`, `app/account/oauth-delete.tsx` | `/api/auth/email/*`, `/api/auth/delete-oauth`, `/api/account/consent` | D1 + Firebase | **Implemented** |
| **Admin Portal & Analytics** | `app/admin/page.tsx`, `app/admin/admin-dashboard.tsx`, `components/analytics-tracker.tsx` | `/api/analytics`, `/api/admin/overview`, `/api/admin/members` (`lib/admin/*`) | D1 (`admin_owner`, `admin_members`, `admin_audit`, `analytics_*`) | **Implemented** (requires `HARNESS_ADMIN_OWNER_EMAIL` + Google/ChatGPT owner) |
| **USCIS Source Monitor** | `components/uscis-guidance-updates.tsx` | `/api/uscis-guidance` (`lib/uscis-source-monitor.ts`) | D1 (`uscis_source_snapshots`) | **Implemented** |
| **Integration Engine (`/v1/*` & Cron)** | None directly wired in `workspace.tsx` | `/v1/[[...segments]]` (`lib/integrations/*`), `worker/index.ts` `scheduled()` | D1 (`integration_cases`, `integration_case_chunks`), S3/R2, OpenAI Responses | **Backend-only / Partially Wired** |

---

## 3. Existing Functionality (Verified)
- **Authentication & Sessions (`lib/identity.ts`, `app/auth.ts`):** Supports email/password, Google GIS, and ChatGPT proxy headers. Tab-level account isolation is enforced via `X-Harness-Account` (`matchesExpectedAccount`) and same-origin checks (`isSameOrigin` / `sameOrigin`).
- **Workspace State & Case Persistence (`lib/model.ts`, `app/api/case/route.ts`):** Full EB-1A model (`C01`–`C10`), sample case (`Maya Chen`), optimistic concurrency (`expectedRevision`), claim revision history & locking, manual sections, and composition snapshots.
- **Evidence Storage (`lib/evidence-storage.ts`, `lib/evidence-d1.ts`, `lib/evidence-deletion.ts`):** Content-hash deduplication, idempotent `putIfAbsent` R2 writes, D1 transactional deletion tombstones (`evidence_deletions`), and folder hierarchy (`evidence_folders.ts`).
- **Admin & Privacy-Preserving Analytics (`lib/admin/access.ts`, `lib/admin/analytics.ts`):** Owner bootstrap from `HARNESS_ADMIN_OWNER_EMAIL`, audited admin grants/revocations, 90-day analytics retention, DNT/GPC opt-out, and no raw IP or document content logging.

---

## 4. Incomplete Functionality
1. **Cloud Drive Provider Setup (`lib/drives/config.ts`):**
   - Only `google_drive` and `onedrive` OAuth are implemented in `lib/drives/config.ts` (iCloud is `device_import` only). Requires `HARNESS_DRIVE_GOOGLE_CLIENT_ID`, `HARNESS_DRIVE_GOOGLE_CLIENT_SECRET`, `HARNESS_DRIVE_MICROSOFT_CLIENT_ID`, `HARNESS_DRIVE_MICROSOFT_CLIENT_SECRET`, and `HARNESS_DRIVE_TOKEN_SECRET` (≥ 32 chars), none of which are present in `.dev.vars`.
2. **Server-Side Evidence Processing (`lib/evidence-storage.ts`, `app/workspace.tsx`):**
   - Uploaded files remain in quarantine (`status: 'needs_attention'`). Server-side AV scanning, server-side OCR/text extraction, AI criterion evaluation runs, and official PDF form template assembly are not connected in the workspace UI.
3. **Attorney Review & Collaboration:**
   - UI explicitly notes attorney invitations and secure attorney sharing are not connected in this release.
4. **Integration Engine (`/v1/[[...segments]]` & `lib/integrations/`):**
   - Full backend domain, chunked D1 transactions, S3/R2 blob store, and scheduled worker exist, but `workspace.tsx` does not drive `/v1/*` jobs in the UI.
5. **Firebase Social OAuth UI (`app/oauth-providers.tsx`):**
   - `lib/auth/oauth.ts` supports `google`, `apple`, and `microsoft`, but `oauth-providers.tsx` only exposes Google (and ChatGPT), with no Apple or Microsoft buttons.

---

## 5. Broken Functionality
1. **Failing Automated Test (`tests/e2e-live-firebase.test.ts:115`):**
   - `Comprehensive End-to-End Live Firebase Auth Requirements Verification` fails with `AssertionError: Registration must return 202 Accepted (422 !== 202)` because `register` now requires storage consent / policy version fields that this test payload does not send.
2. **Legacy Drive Token Endpoint (`app/api/drives/token/route.ts`):**
   - Intentionally returns `410 Gone` (`legacy_flow_removed`) — any client expecting direct bearer token persistence will fail unless using `/api/drives/connect` PKCE OAuth.
3. **Local ChatGPT OAuth (`POST /api/auth/chatgpt`):**
   - Redirects to `/signin-with-chatgpt?return_to=%2Fonboarding`, which has no Next.js route in `app/` (it relies on the external ChatGPT hosting proxy).
4. **Local Google Sign-In on `127.0.0.1:5173`:**
   - Google Identity Services (`gsi/client`) rejects `http://127.0.0.1:5173` unless the origin (typically `http://localhost:5173`) is registered in Google Cloud Console Authorized JavaScript Origins.

---

## 6. Missing Functionality
- **Dropbox OAuth backend** (removed from `lib/drives/config.ts`, though UI previously referenced multiple providers).
- **Virus/malware scanning & server-side PDF/DOCX extraction** before marking evidence `ready`.
- **Live AI criterion evaluation & official USCIS PDF form filling/packet export** wired into the main workspace.
- **Attorney invite / external reviewer portal** (`attorney_reviewed` status exists in `lib/model.ts`, no workflow to invite an attorney).
- **Root `wrangler.jsonc` / `wrangler.toml`** (running `npx wrangler d1 migrations ...` directly fails with `No configuration file found` because Wrangler config is generated dynamically in `vite.config.ts` / `dist/server/wrangler.json`).

---

## 7. Database Dependencies & Required Migrations

All 24 tables defined in `db/schema.ts` + `drizzle/0000`–`0011`:
- **Core / Cases:** `cases`, `account_intake_entries`, `account_storage_consents`
- **Evidence:** `evidence_objects`, `evidence_deletions`
- **Integrations:** `integration_cases`, `integration_case_chunks`
- **Auth:** `auth_challenges`, `auth_sessions`, `password_accounts`, `email_challenges`, `password_sessions`, `auth_rate_limits`
- **Admin & Analytics:** `admin_owner`, `admin_members`, `admin_audit`, `analytics_users`, `analytics_events`, `analytics_meta`
- **USCIS & Drives:** `uscis_source_snapshots`, `cloud_drive_connections`, `cloud_drive_authorizations`, plus legacy `connected_drives` (retired credentials in `0010_thankful_midnight.sql`)

### Required Migrations (`drizzle/` & `drizzle/meta/_journal.json`)
All 12 migration files (`0000_same_leopardon.sql` through `0011_account_storage_consent.sql`) are registered in `drizzle/meta/_journal.json`.  
**Operational Requirement:** Any fresh or existing local/remote D1 environment **must** have `0000`–`0011` applied (missing `0002`, `0003`, `0005`, `0009`, `0011` causes `503` on `/api/auth/google` and `/api/analytics`, and blocks `/onboarding` and `/workspace` from opening).

---

## 8. API & External Dependencies

| Dependency | Used By | Required Env / Binding |
|---|---|---|
| Cloudflare D1 | All auth, case, evidence, admin, analytics, drives, USCIS monitor | `env.DB` |
| Cloudflare R2 | Evidence upload/read/delete, drive import | `env.BUCKET` |
| AWS S3 (optional) | Integration blob store (`lib/integrations/providers.ts`) | `HARNESS_S3_BUCKET`, `HARNESS_S3_REGION`, `HARNESS_S3_ACCESS_KEY_ID`, `HARNESS_S3_SECRET_ACCESS_KEY` |
| Firebase Auth | Email/password & social OAuth (`lib/auth/firebase.ts`, `lib/auth/oauth.ts`) | `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID` |
| Google Identity Services | Google Sign-In (`lib/auth/google.ts`) | `HARNESS_GOOGLE_CLIENT_ID` |
| Cloudflare Turnstile | Signup/login/forgot/reset bot protection | `HARNESS_TURNSTILE_SITE_KEY`, `HARNESS_TURNSTILE_SECRET_KEY` |
| Cloud Drive OAuth | Google Drive & OneDrive PKCE (`lib/drives/config.ts`) | `HARNESS_DRIVE_TOKEN_SECRET` (≥32 chars), `HARNESS_DRIVE_GOOGLE_*`, `HARNESS_DRIVE_MICROSOFT_*` |
| Email Delivery | Verification & reset emails | `EMAIL` binding, `HARNESS_MAIL_MODE`, `HARNESS_MAIL_FROM`, `HARNESS_MAIL_API_URL`, `HARNESS_MAIL_API_KEY` |
| Admin Owner Bootstrap | First owner binding (`lib/admin/access.ts`) | `HARNESS_ADMIN_OWNER_EMAIL` |
| OpenAI Responses (Integrations) | `lib/integrations/providers.ts` | `OPENAI_API_KEY`, `HARNESS_MODEL`, `HARNESS_WORKER_SECRET` |

---

## 9. Security Concerns
1. **Legacy `connected_drives` Table Cleanup:** Migration `0010_thankful_midnight.sql` clears plaintext `access_token` / `refresh_token` in `connected_drives` (`UPDATE connected_drives SET access_token = NULL...`). Ensure `0010` is applied in all environments before production so no legacy plaintext OAuth tokens remain.
2. **Drive Token Encryption Secret (`HARNESS_DRIVE_TOKEN_SECRET`):** `lib/drives/config.ts` requires a ≥ 32-character secret to encrypt OAuth tokens/verifiers in `cloud_drive_connections` and `cloud_drive_authorizations`. Without it, cloud drive OAuth is disabled.
3. **Admin Owner Bootstrap Guard:** `HARNESS_ADMIN_OWNER_EMAIL` binds `admin_owner` on first verified Google/ChatGPT sign-in; ensure it is set to the exact owner email before exposing `/admin` in production.
4. **S3 vs R2 Divergence:** `/api/evidence` (`lib/evidence-repository.ts`) currently writes to `env.BUCKET` (R2), whereas `lib/integrations/providers.ts` also supports versioned S3. Confirm which storage backend is authoritative for production evidence.
5. **Local Dev Mock Auth Flag:** `vite.config.ts` enables `sites({ mockAuth: !managedLinux })` during Vite dev; verify production builds never ship dev mock bindings (handled by `command === "build" ? { vars: {} } : {}`).

---

## 10. Testing Gaps
- **Failing E2E Test:** `tests/e2e-live-firebase.test.ts` fails on `register` (`422` vs `202`) due to updated storage consent / policy version requirements.
- **No Browser / UI Integration Tests:** All 43 test files in `tests/*.test.ts` are Node unit/HTTP/SQLite tests; there are no Playwright/Cypress UI tests covering `app/workspace.tsx`, `app/drive-connect.tsx`, `app/auth-entry.tsx`, or `app/onboarding/setup.tsx`.
- **No Automated Migration Parity Check:** No test verifies that `drizzle/*.sql` + `_journal.json` match `db/schema.ts` or that a fresh D1 database boots cleanly through `/onboarding` and `/workspace`.
- **Drive & Evidence E2E Gaps:** `drive-connections.test.ts` and `evidence-storage.test.ts` use fixtures/mocks; live Google Drive / OneDrive OAuth callbacks and R2/S3 multipart uploads are not exercised end-to-end.

---

## 11. Recommended Implementation Order
1. **Fix the broken E2E test (`tests/e2e-live-firebase.test.ts`)** so `npm test` passes 416/416.
2. **Add a repeatable D1 migration command/script** (e.g., `npm run db:migrate:local`) so local and CI D1 databases always stay synced with `drizzle/0000`–`0011`.
3. **Configure Cloud Drive OAuth env vars** (`HARNESS_DRIVE_TOKEN_SECRET`, Google Drive & OneDrive client IDs/secrets) and verify `DriveConnect` PKCE flow end-to-end.
4. **Add `http://localhost:5173` (and production domain) to Google Cloud Console & Firebase Authorized Domains** to unblock local Google Sign-In testing.
5. **Connect server-side evidence scanning & extraction** (wire `/api/evidence` quarantine promotion and `/v1/*` integration jobs into `app/workspace.tsx`).
6. **Add UI/browser smoke tests** for `/signin`, `/signup/consent`, `/onboarding`, `/evidence-setup`, and `/workspace`.
