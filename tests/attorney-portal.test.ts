import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createEmptyCase } from '../lib/model.ts';
import { getAttorneyAccess } from '../lib/attorney/access.ts';
import { acceptAttorneyInvite, inspectAttorneyInvite, inviteAttorney } from '../lib/attorney/invites.ts';
import { getAssignedCaseDetail, listAssignedCases, saveAttorneyReview } from '../lib/attorney/cases.ts';
import { assignCaseToAttorney, listAdminAttorneys, listAdminUserCaseSummaries, setAttorneyStatus, unassignCaseFromAttorney } from '../lib/admin/attorneys.ts';

function fixture() {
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
    async batch(statements: { run(): Promise<unknown> }[]) {
      sqlite.exec('BEGIN');
      try {
        const res = [];
        for (const s of statements) res.push(await s.run());
        sqlite.exec('COMMIT');
        return res;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  } as unknown as D1Database;

  const emails: { to: string; subject: string; text: string }[] = [];
  const env = {
    DB: db,
    EMAIL: { async send(msg: { to: string; subject: string; text: string }) { emails.push(msg); } },
    HARNESS_MAIL_MODE: 'local',
    HARNESS_MAIL_FROM: 'Harness Law <no-reply@example.test>',
  };

  return { sqlite, db, env, emails };
}

test('admin invites attorney, attorney verifies via single-use link, and admin assigns case', async () => {
  const f = fixture();
  try {
    const admin = { role: 'owner' as const, userId: 'google:owner', email: 'owner@harnesslaw.test', displayName: 'Owner' };

    // Seed an applicant user and case
    const applicantCase = createEmptyCase();
    applicantCase.id = 'case-applicant-1';
    applicantCase.profile.fullName = 'Jane Doe';
    applicantCase.profile.email = 'jane@example.test';
    applicantCase.professional.field = 'Distributed Systems';
    applicantCase.criteria = ['C04', 'C05'];
    applicantCase.runs.C04.result = {
      id: 'res-1',
      criterion: 'C04',
      revision: 1,
      sourceVersions: [],
      claims: [{
        id: 'claim-1',
        text: 'Jane Doe judged 4 peer-reviewed papers.',
        citations: [],
        supportStatus: 'needs_review',
        reviewStatus: 'unreviewed',
        locked: false,
        revision: 1,
        history: [],
      }],
      stale: false,
      createdAt: new Date().toISOString(),
      moduleVersion: '1',
      ruleVersion: '1',
    };

    f.sqlite.prepare('INSERT INTO analytics_users (user_id, provider, email, display_name, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)')
      .run('google:jane', 'google', 'jane@example.test', 'Jane Doe', 1000, 2000);
    f.sqlite.prepare('INSERT INTO cases (owner_id, case_id, revision, state_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('google:jane', applicantCase.id, 1, JSON.stringify(applicantCase), new Date().toISOString());

    // 1. Admin invites attorney
    const inviteRes = await inviteAttorney(f.db, f.env, 'https://harnesslaw.ai/api/admin/attorneys', admin, {
      name: 'Jordan Patel, Esq.',
      email: 'jordan@firm.test',
    });
    assert.equal(inviteRes.attorney.status, 'invited');
    assert.equal(f.emails.length, 1);
    const match = f.emails[0].text.match(/token=([A-Za-z0-9_-]+)/);
    assert.ok(match, 'Invite email must contain verification token');
    const rawToken = match[1];

    // Cannot assign case before attorney accepts invite
    await assert.rejects(
      assignCaseToAttorney(f.db, admin, { ownerId: 'google:jane', caseId: applicantCase.id, attorneyId: inviteRes.attorney.id }),
      /active verified attorneys/,
    );

    // 2. Attorney inspects & accepts invite
    const inspected = await inspectAttorneyInvite(f.db, rawToken);
    assert.equal(inspected.valid, true);
    const accepted = await acceptAttorneyInvite(f.db, 'https://harnesslaw.ai/api/attorney/accept', rawToken, 'strong-attorney-pass', false);
    assert.equal(accepted.redirectTo, '/attorney');

    // Single-use token cannot be reused
    const reused = await inspectAttorneyInvite(f.db, rawToken);
    assert.equal(reused.valid, false);

    // Active attorney access is granted
    const access = await getAttorneyAccess(f.db, { userId: accepted.userId, email: accepted.email, displayName: accepted.name, fullName: accepted.name, provider: 'password' });
    assert.ok(access);
    assert.equal(access.attorneyId, inviteRes.attorney.id);

    // 3. Admin sees user summary and assigns case
    const summariesBefore = await listAdminUserCaseSummaries(f.db);
    assert.equal(summariesBefore.length, 1);
    assert.equal(summariesBefore[0].criteriaCount, 2);
    assert.equal(summariesBefore[0].assignedAttorneyId, null);

    await assignCaseToAttorney(f.db, admin, {
      ownerId: 'google:jane',
      caseId: applicantCase.id,
      attorneyId: inviteRes.attorney.id,
      adminNote: 'Priority review',
    });

    const summariesAfter = await listAdminUserCaseSummaries(f.db);
    assert.equal(summariesAfter[0].assignedAttorneyId, inviteRes.attorney.id);
    assert.equal((await listAdminAttorneys(f.db))[0].assignedCount, 1);

    // 4. Attorney sees assigned case & marks claim attorney_reviewed
    const assigned = await listAssignedCases(f.db, access.attorneyId);
    assert.equal(assigned.length, 1);
    assert.equal(assigned[0].caseId, applicantCase.id);

    const updatedDetail = await saveAttorneyReview(f.db, access.attorneyId, applicantCase.id, {
      targetType: 'claim',
      targetId: 'claim-1',
      status: 'approved',
      note: 'Verified judging record.',
      claimReviewStatus: 'attorney_reviewed',
      claimLocked: true,
    });
    assert.equal(updatedDetail.state.runs.C04.result?.claims[0].reviewStatus, 'attorney_reviewed');
    assert.equal(updatedDetail.state.runs.C04.result?.claims[0].locked, true);
    assert.equal(updatedDetail.reviews.length, 1);

    // Unassigned case is forbidden
    await unassignCaseFromAttorney(f.db, admin, applicantCase.id, 'google:jane');
    await assert.rejects(getAssignedCaseDetail(f.db, access.attorneyId, applicantCase.id), /not assigned/);

    // Suspended attorney loses access
    await setAttorneyStatus(f.db, admin, access.attorneyId, 'suspended');
    assert.equal(await getAttorneyAccess(f.db, { userId: accepted.userId, email: accepted.email, displayName: accepted.name, fullName: accepted.name, provider: 'password' }), null);
  } finally {
    f.sqlite.close();
  }
});
