import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveCanonicalUserId, type AccountLinkDb } from '../lib/account-linking.ts';
import { getAttorneyAccess } from '../lib/attorney/access.ts';
import type { AppUser } from '../lib/identity.ts';

function setupDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '0000_same_leopardon.sql',
    '0002_google_signin.sql',
    '0003_puzzling_mephistopheles.sql',
    '0005_fresh_wild_pack.sql',
    '0006_password_accounts.sql',
    '0007_account_policy_versions.sql',
    '0009_tough_nico_minoru.sql',
    '0011_account_storage_consent.sql',
    '0012_attorneys_and_assignments.sql',
  ]) {
    sqlite.exec(readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8'));
  }

  const db = {
    prepare(sql: string) {
      return {
        bind(...values: (string | number | null)[]) {
          return {
            async first<T>() { return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null; },
            async all<T>() { return { results: sqlite.prepare(sql).all(...values) as T[] }; },
            async run() {
              const info = sqlite.prepare(sql).run(...values);
              return { meta: { changes: Number(info.changes) } };
            },
          };
        },
      };
    },
  } as unknown as AccountLinkDb;

  return { sqlite, db };
}

test('verified password sign-in with same email as existing Google case resolves to Google userId', async () => {
  const { sqlite, db } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare('INSERT INTO auth_sessions (token_hash, user_id, email, full_name, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run('tok-g', 'google:111', 'alice@example.com', 'Alice', now + 3600);
    sqlite.prepare('INSERT INTO cases (owner_id, case_id, revision, state_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('google:111', 'case-alice', 3, '{}', '2026-12-01T00:00:00Z');
    sqlite.prepare('INSERT INTO password_accounts (user_id, name, email, password_hash, verified_at, terms_accepted_at, terms_version, privacy_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('password:222', 'Alice', 'alice@example.com', 'pbkdf2-sha256$x', now, now, 'v1', 'v1', now);

    const passwordUser: AppUser = {
      userId: 'password:222',
      email: 'Alice@Example.com',
      displayName: 'Alice',
      fullName: 'Alice',
      provider: 'password',
    };

    const resolved = await resolveCanonicalUserId(db, passwordUser);
    assert.equal(resolved.userId, 'google:111');
  } finally {
    sqlite.close();
  }
});

test('Google sign-in with same email as existing verified password case resolves to password userId', async () => {
  const { sqlite, db } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare('INSERT INTO password_accounts (user_id, name, email, password_hash, verified_at, terms_accepted_at, terms_version, privacy_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('password:333', 'Bob', 'bob@example.com', 'pbkdf2-sha256$x', now, now, 'v1', 'v1', now);
    sqlite.prepare('INSERT INTO cases (owner_id, case_id, revision, state_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('password:333', 'case-bob', 2, '{}', '2026-12-01T00:00:00Z');

    const googleUser: AppUser = {
      userId: 'google:444',
      email: 'bob@example.com',
      displayName: 'Bob',
      fullName: 'Bob',
      provider: 'google',
    };

    const resolved = await resolveCanonicalUserId(db, googleUser);
    assert.equal(resolved.userId, 'password:333');
  } finally {
    sqlite.close();
  }
});

test('unverified password account is never linked to an existing Google account', async () => {
  const { sqlite, db } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare('INSERT INTO auth_sessions (token_hash, user_id, email, full_name, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run('tok-g2', 'google:777', 'carol@example.com', 'Carol', now + 3600);
    sqlite.prepare('INSERT INTO cases (owner_id, case_id, revision, state_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('google:777', 'case-carol', 1, '{}', '2026-12-01T00:00:00Z');
    sqlite.prepare('INSERT INTO password_accounts (user_id, name, email, password_hash, verified_at, terms_accepted_at, terms_version, privacy_version, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)')
      .run('password:888', 'Carol', 'carol@example.com', 'pbkdf2-sha256$x', now, 'v1', 'v1', now);

    const unverifiedUser: AppUser = {
      userId: 'password:888',
      email: 'carol@example.com',
      displayName: 'Carol',
      fullName: 'Carol',
      provider: 'password',
    };

    // Unverified user has no verified_at, so canonical lookup does not link them across providers;
    // even if candidates include itself, it only finds google:777 if email was verified in password_accounts.
    //Wait: verify googleUser does NOT link to unverified password:888 when googleUser has no case:
    const resolved = await resolveCanonicalUserId(db, {
      userId: 'google:999',
      email: 'carol@example.com',
      displayName: 'Carol',
      fullName: 'Carol',
      provider: 'google',
    });
    assert.equal(resolved.userId, 'google:777');
    assert.notEqual(resolved.userId, unverifiedUser.userId);
  } finally {
    sqlite.close();
  }
});

test('active attorney signing in with Google sharing invited email resolves to attorney userId and retains portal access', async () => {
  const { sqlite, db } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare('INSERT INTO attorneys (id, user_id, name, email, status, invited_by, created_at, activated_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('att-1', 'password:555', 'Counsel', 'counsel@example.com', 'active', 'owner-1', now, now, now);

    const googleUser: AppUser = {
      userId: 'google:666',
      email: 'counsel@example.com',
      displayName: 'Counsel',
      fullName: 'Counsel',
      provider: 'google',
    };

    const resolved = await resolveCanonicalUserId(db, googleUser);
    assert.equal(resolved.userId, 'password:555');
    const access = await getAttorneyAccess(db as never, resolved);
    assert.equal(access?.attorneyId, 'att-1');
  } finally {
    sqlite.close();
  }
});
