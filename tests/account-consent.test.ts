import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { acceptAccountConsent, getAccountConsent, hasStorageConsent, STORAGE_CONSENT_VERSION, withdrawAccountConsent } from '../lib/account-consent.ts';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_same_leopardon.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../drizzle/0011_account_storage_consent.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql: string) { return { bind(...values: (string | number | null)[]) { return {
      async first<T>() { return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null; },
      async run() { return sqlite.prepare(sql).run(...values); },
    }; } }; },
    async batch(statements: { run(): Promise<unknown> }[]) {
      sqlite.exec('BEGIN');
      try { const result = []; for (const statement of statements) result.push(await statement.run()); sqlite.exec('COMMIT'); return result; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  function caseFor(owner: string, consent: boolean) {
    sqlite.prepare('INSERT INTO cases(owner_id,case_id,revision,state_json,updated_at) VALUES(?,?,?,?,?)')
      .run(owner, `case-${owner}`, 3, JSON.stringify({ id: `case-${owner}`, consent, profile: { fullName: 'Preserved Applicant' }, revision: 3 }), '2026-11-20T00:00:00.000Z');
  }
  return { sqlite, db: db as never, caseFor };
}

test('new Google, Firebase, and ChatGPT accounts need explicit permission; acceptance survives sign-ins and new cases', async () => {
  const f = fixture();
  try {
    for (const owner of ['google:123', 'password:firebase', 'chatgpt:123']) {
      assert.equal(await getAccountConsent(f.db, owner), null);
      await acceptAccountConsent(f.db, owner, 'signup', '2026-11-28T12:00:00.000Z');
      const first = await getAccountConsent(f.db, owner);
      assert.equal(first?.policy_version, STORAGE_CONSENT_VERSION);
      assert.equal(hasStorageConsent(first), true);
      await acceptAccountConsent(f.db, owner, 'signup', '2026-11-28T13:00:00.000Z');
      assert.equal((await getAccountConsent(f.db, owner))?.accepted_at, first?.accepted_at);
      f.caseFor(owner, false);
      await acceptAccountConsent(f.db, owner);
      const row = f.sqlite.prepare('SELECT revision,state_json FROM cases WHERE owner_id=?').get(owner) as { revision: number; state_json: string };
      assert.equal(row.revision, 4);
      assert.equal(JSON.parse(row.state_json).consent, true);
      assert.equal(JSON.parse(row.state_json).profile.fullName, 'Preserved Applicant');
    }
    assert.equal(await getAccountConsent(f.db, 'another-owner'), null);
  } finally { f.sqlite.close(); }
});

test('legacy affirmative permission migrates once without fabricating its date; false permission never migrates', async () => {
  const f = fixture();
  try {
    f.caseFor('legacy-yes', true); f.caseFor('legacy-no', false);
    const migrated = await getAccountConsent(f.db, 'legacy-yes');
    assert.equal(migrated?.source, 'legacy-case');
    assert.equal(migrated?.accepted_at, null);
    assert.equal(hasStorageConsent(migrated), true);
    assert.equal(await getAccountConsent(f.db, 'legacy-no'), null);
    await getAccountConsent(f.db, 'legacy-yes');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM account_storage_consents').get()?.n, 1);
  } finally { f.sqlite.close(); }
});

test('withdrawal atomically updates case and revision, remains withdrawn even if stale case JSON says true, and needs explicit reacceptance', async () => {
  const f = fixture();
  try {
    f.caseFor('owner', true);
    await getAccountConsent(f.db, 'owner');
    await withdrawAccountConsent(f.db, 'owner', '2026-11-28T14:00:00.000Z');
    let row = f.sqlite.prepare('SELECT revision,state_json FROM cases WHERE owner_id=?').get('owner') as { revision: number; state_json: string };
    assert.equal(row.revision, 4); assert.equal(JSON.parse(row.state_json).consent, false);
    f.sqlite.prepare("UPDATE cases SET state_json=json_set(state_json,'$.consent',json('true')) WHERE owner_id=?").run('owner');
    assert.equal(hasStorageConsent(await getAccountConsent(f.db, 'owner')), false);
    await acceptAccountConsent(f.db, 'owner', 'account-settings', '2026-11-28T15:00:00.000Z');
    const accepted = await getAccountConsent(f.db, 'owner');
    assert.equal(hasStorageConsent(accepted), true);
    assert.equal(accepted?.accepted_at, '2026-11-28T15:00:00.000Z');
  } finally { f.sqlite.close(); }
});
