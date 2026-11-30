# Authentication & OAuth Architecture

Harness LAW strictly separates **Account Sign-In OAuth** (`lib/auth/*`) from **External Cloud Drive OAuth** (`lib/drives/*`).

## 1. Supported Account Sign-In Flows

| Provider | Frontend | Backend | Token / Session Storage |
|---|---|---|---|
| **Email & Password** | `app/auth-form.tsx` | `/api/auth/email/[action]` (`lib/auth/email-password.ts`, `firebase.ts`) | Hashed session tokens in `password_sessions` (`__Host-harness_password_session`), challenges in `email_challenges`, Turnstile + `auth_rate_limits` |
| **Google (GIS)** | `app/google-signin.tsx` | `/api/auth/google` (`lib/auth/google.ts`, `verify.ts`) | Nonce challenges in `auth_challenges`, hashed sessions in `auth_sessions`, verified via Google JWKS (`jose`) |
| **Apple** | `app/oauth-providers.tsx` | `/api/auth/oauth/apple` -> `/api/auth/oauth/callback` (`lib/auth/oauth.ts`) | Firebase `createAuthUri` / `signInWithIdp`, `form_post` CSP-nonce bridge, preserves first-time Apple name disclosure |
| **Microsoft** | `app/oauth-providers.tsx` | `/api/auth/oauth/microsoft` -> `/api/auth/oauth/callback` (`lib/auth/oauth.ts`) | Firebase `createAuthUri` / `signInWithIdp`, SHA-256 `stateDigest` cookie validation |
| **ChatGPT (Platform Proxy)** | `app/oauth-providers.tsx` | `/api/auth/chatgpt` (`app/chatgpt-auth.ts`) | Platform-injected `oai-authenticated-user-id` & `oai-authenticated-user-email` headers (no standalone local OAuth flow) |

## 2. Security Guarantees
- **Consent & Policy Versions:** All account registrations and first-time logins enforce `account_storage_consents` (`/signup/consent` if absent).
- **No Browser Token Storage:** Session cookies are `HttpOnly`, `SameSite=Lax`, and `__Host-` prefixed in HTTPS environments.
- **Account Linking Protection:** `lib/auth/oauth.ts` verifies `emailVerified === true`, rejects `needConfirmation`, and blocks email collisions across distinct `user_id`s.
- **Session Revocation:** Password change and logout-all revoke all `password_sessions` for the user.

## 3. Required Provider Console Setup (Manual)
1. **Google Cloud Console:** Add `http://localhost:5173` (dev) and staging/prod domains to **Authorized JavaScript origins** for `HARNESS_GOOGLE_CLIENT_ID`.
2. **Firebase Authentication Console:** Enable **Google**, **Apple**, and **Microsoft** sign-in providers, and add `localhost`, `127.0.0.1`, staging, and production domains to **Authorized domains**.
3. **Apple Developer / Azure AD:** Configure Apple Services ID (`return_to` callback: `https://<firebase-project>.firebaseapp.com/__/auth/handler`) and Microsoft Entra App Registration credentials in Firebase.
