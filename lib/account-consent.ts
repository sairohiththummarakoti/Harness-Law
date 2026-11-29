/** Account-wide evidence storage permission, independent of a case or sign-in provider. */
export const STORAGE_CONSENT_VERSION = 'private-evidence-2026-11-28';
export type ConsentDatabase = Pick<D1Database, 'prepare' | 'batch'>;
export interface AccountConsent {
  owner_id: string;
  policy_version: string;
  accepted_at: string | null;
  recorded_at: string;
  revoked_at: string | null;
  source: string;
}

export async function getAccountConsent(db: Pick<D1Database, 'prepare'>, ownerId: string): Promise<AccountConsent | null> {
  if (!ownerId.trim()) throw new Error('A signed-in account is required.');
  const existing = await db.prepare('SELECT * FROM account_storage_consents WHERE owner_id = ?').bind(ownerId).first<AccountConsent>();
  if (existing) return existing;
  // Migrate only an affirmative permission already saved by this account. Do
  // not invent its original acceptance time or revive a withdrawn permission.
  await db.prepare(`INSERT OR IGNORE INTO account_storage_consents
    (owner_id, policy_version, accepted_at, recorded_at, revoked_at, source)
    SELECT owner_id, 'legacy-case-consent', NULL, ?, NULL, 'legacy-case'
    FROM cases WHERE owner_id = ? AND json_extract(state_json, '$.consent') = 1`)
    .bind(new Date().toISOString(), ownerId).run();
  return db.prepare('SELECT * FROM account_storage_consents WHERE owner_id = ?').bind(ownerId).first<AccountConsent>();
}

export function hasStorageConsent(consent: AccountConsent | null): boolean {
  return consent !== null && consent.revoked_at === null;
}

export function consentCaseUpdate(db: Pick<D1Database, 'prepare'>, ownerId: string, accepted: boolean, at: string) {
  // Increment revisions so a stale tab cannot overwrite withdrawal. JSON true
  // and false stay booleans rather than SQLite's numeric 1/0 values.
  return db.prepare(`UPDATE cases SET state_json = json_set(state_json,
    '$.consent', json(?), '$.revision', revision + 1, '$.updatedAt', ?),
    revision = revision + 1, updated_at = ?
    WHERE owner_id = ? AND COALESCE(json_extract(state_json, '$.consent'), 0) != ?`)
    .bind(accepted ? 'true' : 'false', at, at, ownerId, accepted ? 1 : 0);
}

export async function acceptAccountConsent(db: ConsentDatabase, ownerId: string, source = 'signup', at = new Date().toISOString()): Promise<void> {
  if (!ownerId.trim()) throw new Error('A signed-in account is required.');
  await db.batch([
    db.prepare(`INSERT INTO account_storage_consents (owner_id, policy_version, accepted_at, recorded_at, revoked_at, source)
      VALUES (?, ?, ?, ?, NULL, ?)
      ON CONFLICT(owner_id) DO UPDATE SET policy_version = excluded.policy_version,
        accepted_at = excluded.accepted_at, recorded_at = excluded.recorded_at, revoked_at = NULL, source = excluded.source
      WHERE account_storage_consents.revoked_at IS NOT NULL`)
      .bind(ownerId, STORAGE_CONSENT_VERSION, at, at, source),
    consentCaseUpdate(db, ownerId, true, at),
  ]);
}

export async function withdrawAccountConsent(db: ConsentDatabase, ownerId: string, at = new Date().toISOString()): Promise<void> {
  const existing = await getAccountConsent(db, ownerId);
  if (!existing) throw new Error('No recorded permission to withdraw.');
  await db.batch([
    db.prepare('UPDATE account_storage_consents SET revoked_at = COALESCE(revoked_at, ?) WHERE owner_id = ?').bind(at, ownerId),
    consentCaseUpdate(db, ownerId, false, at),
  ]);
}
