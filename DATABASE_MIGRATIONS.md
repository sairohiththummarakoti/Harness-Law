# Database Migrations

Harness LAW uses **Cloudflare D1** (SQLite) with **Drizzle ORM** (`db/schema.ts`).

## Migration Files (`drizzle/`)
All schema changes are tracked as ordered SQL files (`0000`–`0011`+) in `drizzle/` and indexed in `drizzle/meta/_journal.json`:

- `0000_same_leopardon.sql` — `cases`, `evidence_objects`
- `0001_integration_cases.sql` — `integration_cases`, `integration_case_chunks`
- `0002_google_signin.sql` — `auth_challenges`, `auth_sessions`
- `0003_puzzling_mephistopheles.sql` — `admin_owner`, `admin_members`, `admin_audit`, `analytics_users`, `analytics_events`, `analytics_meta`
- `0004_dear_stingray.sql` — `evidence_deletions`, `evidence_objects.deleted_at`
- `0005_fresh_wild_pack.sql` — `account_intake_entries`
- `0006_password_accounts.sql` — `password_accounts`, `email_challenges`, `password_sessions`, `auth_rate_limits`
- `0007_account_policy_versions.sql` — `password_accounts.terms_version`, `privacy_version`
- `0008_rare_mandarin.sql` — `uscis_source_snapshots`
- `0009_tough_nico_minoru.sql` — `account_intake_entries` flow version & completion columns
- `0010_thankful_midnight.sql` — `cloud_drive_connections`, `cloud_drive_authorizations`, legacy `connected_drives` credential retirement
- `0011_account_storage_consent.sql` — `account_storage_consents`

## Repeatable Commands

- **Validate migrations against a fresh in-memory SQLite DB & journal:**
  ```bash
  npm run db:migrate:check
  ```
- **Apply all pending migrations to local Miniflare/Wrangler D1 (`.wrangler/state`):**
  ```bash
  npm run db:migrate:local
  ```
- **Generate a new Drizzle migration after editing `db/schema.ts`:**
  ```bash
  npm run db:generate
  ```
- **Apply to remote Cloudflare D1 (staging / production):**
  Because `wrangler.json` is generated dynamically at build time into `dist/server/wrangler.json`, build first and target the environment's D1 database:
  ```bash
  npm run build
  npx wrangler d1 migrations apply <DATABASE_NAME> --remote --config dist/server/wrangler.json
  ```
