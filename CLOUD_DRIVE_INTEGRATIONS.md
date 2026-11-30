# Cloud Drive Integrations

## Architecture (`lib/drives/`, `app/drive-connect.tsx`, `app/api/drives/*`)
- **Supported Server-Side OAuth Providers:** **Google Drive** (`google_drive`) and **Microsoft OneDrive** (`onedrive`).
- **OAuth & Token Security:**
  - Uses Authorization Code + **PKCE (S256)** via `/api/drives/connect` and `/api/drives/callback`.
  - Authorization transactions are stored in `cloud_drive_authorizations` with SHA-256 `state_hash` and `browser_hash` bound to an `HttpOnly` cookie.
  - Access and refresh tokens are encrypted with AES-GCM (`seal` / `unseal` using `HARNESS_DRIVE_TOKEN_SECRET`, ≥ 32 chars) in `cloud_drive_connections`. Plaintext tokens are never persisted or sent to the browser.
  - Expired tokens are automatically refreshed in `authorizedConnection()`; revoked/invalid tokens mark the connection `reconnect_required`.
- **Least-Privilege Scopes:**
  - Google Drive: `openid email https://www.googleapis.com/auth/drive.readonly`
  - OneDrive: `openid profile offline_access https://graph.microsoft.com/Files.Read https://graph.microsoft.com/User.Read`
- **Browsing & One-Time Import:**
  - `/api/drives/browse` verifies `assertWithinRoot()` so callers cannot escape the selected `root_id`.
  - `/api/drives/import` (`lib/drives/import.ts`) performs a **one-time import** into Harness LAW's private Evidence Library (S3/R2 + D1). Imported files do **not** continuously sync with the external drive.
- **iCloud:** Represented accurately as `device_import` (`icloud: { mode: 'device_import' }`) via local file/folder picker—never as a server-side OAuth provider.
- **Dropbox:** Explicitly **out of scope** (removed from `lib/drives/config.ts` and UI). Adding Dropbox later requires implementing a `dropbox` entry in `lib/drives/config.ts` + `lib/drives/providers.ts` and registering a Dropbox App key/secret.

## Required Environment Variables
- `HARNESS_DRIVE_TOKEN_SECRET` (≥ 32 characters)
- `HARNESS_DRIVE_GOOGLE_CLIENT_ID`, `HARNESS_DRIVE_GOOGLE_CLIENT_SECRET`
- `HARNESS_DRIVE_MICROSOFT_CLIENT_ID`, `HARNESS_DRIVE_MICROSOFT_CLIENT_SECRET`
