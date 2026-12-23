import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildInventoryJob } from '../lib/context-management/inventory.ts';
import { planningStage } from '../lib/context-management/contract.ts';
import { MAX_CASE_BODY } from '../lib/validation.ts';
import { assignment, fixture, transport } from './fixtures/context-portal.ts';

const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
const safeError = (code: string) => (e: unknown) => e instanceof Error && e.message === code;

test('pull-time checks invalidate same-name replacements, folder moves, reassignment and intake revisions', async () => {
  const f = await fixture(1);
  const doc = f.state.documents[0];
  const scoped = { ...assignment, folderId: 'outer', stage: 'assessment' };
  const initial = await buildInventoryJob(f.context, scoped);
  const name = doc.name;
  f.sql.exec("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.storageVersion','v2')");
  assert.equal(doc.name, name);
  await assert.rejects(initial.readAuthorized(), safeError('STALE'));
  const replacement = await buildInventoryJob(f.context, scoped);
  doc.associations.push({ criterion: 'C04', status: 'confirmed', actor: 'reviewer', revision: 8 });
  f.save();
  await assert.rejects(replacement.readAuthorized(), safeError('STALE'));
  const assigned = await buildInventoryJob(f.context, scoped);
  doc.folderId = null;
  f.save();
  await assert.rejects(assigned.readAuthorized(), safeError('STALE'));
  const moved = await buildInventoryJob(f.context, scoped);
  assert.equal(parse(await moved.readAuthorized()).count, 0);
  f.state.revision++;
  f.save();
  await assert.rejects(moved.readAuthorized(), safeError('STALE'));
});

test('named stages preserve one source across two confirmed assignments only', async () => {
  const f = await fixture(1);
  const doc = f.state.documents[0];
  doc.name = 'Approved Policy.pdf';
  doc.associations = ['C05', 'C06', 'C07'].map(criterion => ({
    criterion, status: criterion === 'C07' ? 'proposed' : 'confirmed', actor: 'demo', revision: 8,
  }));
  f.save();
  const sources = new Set<string>();
  const threads = new Set<string>();
  for (const stage of planningStage.options.filter(s => s !== 'context')) {
    for (const criterion of ['C05', 'C06', 'C07']) {
      const job = await buildInventoryJob(f.context, { ...assignment, criterion, stage });
      const header = parse(await job.readAuthorized());
      assert.equal(header.stage, stage);
      assert.equal(header.policy, null);
      const [item] = parse(await job.readPage(job.manifestRef, 0)).items;
      assert.equal(item.classification, criterion === 'C07' ? 'unclassified' : 'confirmed_association');
      sources.add(item.sourceRef);
      threads.add((await job.resolveRun(assignment.runRef)).internal_ref);
    }
  }
  assert.equal(sources.size, 1);
  assert.equal(threads.size, 24);
  assert.equal(planningStage.safeParse('dispatch').success, false);
});

test('subtree includes nested imported copies but no siblings, filenames, bodies or original keys', async () => {
  const f = await fixture(3);
  const saved = f.sql.prepare('SELECT * FROM cases').get();
  const job = await buildInventoryJob(f.context, { ...assignment, folderId: 'outer' });
  const header = parse(await job.readAuthorized());
  assert.equal(header.count, 2);
  const page = parse(await job.readPage(job.manifestRef, 0));
  assert.equal(new Set(page.items.map((item: {sourceRef: string}) => item.sourceRef)).size, 2);
  assert.equal(page.items[0].classification, 'unclassified');
  assert.deepEqual(parse(job.message), { schemaVersion: 'context.v2', runRef: assignment.runRef });
  assert.doesNotMatch(JSON.stringify([parse(job.message), header, page]), /private-|upload-|owner-demo|s3:|extractedText/);
  assert.deepEqual(f.sql.prepare('SELECT * FROM cases').get(), saved);
  await assert.rejects(job.readPage('other', 0), safeError('DENIED'));
  await assert.rejects(job.resolveRun('other'), safeError('DENIED'));
  await assert.rejects(buildInventoryJob(f.context, { ...assignment, folderId: 'secret' }), safeError('DENIED'));
  f.state.folders![0].parentId = 'deep';
  f.save();
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('BLOCKED'));
});

test('200 attachments, eight pages, immutable deterministic external manifest', async () => {
  const f = await fixture(200);
  assert.equal(MAX_CASE_BODY, 1048576);
  const job = await buildInventoryJob(f.context, assignment);
  assert.equal(f.tracker.reads, 24);
  assert.equal(parse(await job.readAuthorized()).count, 200);
  assert.equal(parse(await job.readPage(job.manifestRef, 175)).items.length, 25);
  assert.equal(f.stored.get(job.manifestRef)?.length, 8);
  assert.ok(Object.isFrozen(f.stored.get(job.manifestRef)));
  f.state.documents.reverse();
  f.save();
  assert.equal((await buildInventoryJob(f.context, assignment)).digest, job.digest);
  f.state.documents.push(f.add(201));
  f.save();
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('BLOCKED'));
});

test('current source survives replacement mid-scan, tombstones exclude immediately, drift never reuses old pages', async () => {
  const f = await fixture(28);
  const initial = await buildInventoryJob(f.context, assignment);
  const doc = f.state.documents[0];
  f.tracker.afterPage = () => {
    f.tracker.afterPage = () => {};
    const replacement = f.add(99);
    f.sql.prepare("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.uploadReplacementSourceId',?) WHERE id=?")
      .run(doc.id, replacement.objectId!);
    doc.objectId = replacement.id;
    doc.version++;
    f.save();
  };
  const next = await buildInventoryJob(f.context, assignment);
  assert.notEqual(next.digest, initial.digest);
  assert.equal((await next.resolveRun(assignment.runRef)).internal_ref,
    (await initial.resolveRun(assignment.runRef)).internal_ref);
  assert.equal(parse(await next.readAuthorized()).count, 28);
  await assert.rejects(initial.readPage(initial.manifestRef, 0), safeError('STALE'));
  f.sql.prepare("UPDATE evidence_objects SET deleted_at='gone' WHERE id=?").run(doc.objectId!);
  await assert.rejects(next.readAuthorized(), safeError('STALE'));
  assert.equal(parse(await (await buildInventoryJob(f.context, assignment)).readAuthorized()).count, 27);
});

test('continuous separate evidence mutations exhaust three comparisons at fixed revision', async () => {
  const f = await fixture(1);
  f.tracker.afterPage = () => {
    f.sql.prepare("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.storageVersion',?)").run('v' + (1 + f.tracker.reads));
  };
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('STALE'));
  assert.equal(f.tracker.reads, 6);
  assert.equal(f.stored.size, 0);
});

test('pending, failed, unreadable, missing derived and R2 fallback all retain distinct opaque references', async () => {
  const f = await fixture(5);
  delete f.context.describe;
  f.sql.exec(`
    UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.processingStatus','extracting') WHERE rowid=1;
    UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.processingStatus','failed') WHERE rowid=2;
    UPDATE evidence_objects SET metadata_json=json_remove(metadata_json,'$.storageVersion') WHERE rowid=3;
    UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.scanClean',1,'$.processingStatus','ready') WHERE rowid=4;
    UPDATE evidence_objects SET object_key='quarantine/${f.owner}/'||id,
      metadata_json=json_set(json_remove(metadata_json,'$.storageVersion'),'$.storageBackend','r2') WHERE rowid=5;
  `);
  const job = await buildInventoryJob(f.context, assignment);
  const { items } = parse(await job.readPage(job.manifestRef, 0));
  assert.deepEqual(items.map((i: {state: string}) => i.state).sort(),
    ['failed', 'missing_derived', 'missing_derived', 'pending', 'unreadable']);
  assert.ok(items.every((i: {artifactRef: string | null}) => i.artifactRef === null));
});

test('exclude reports, drafts, internal documents, summaries and unattached registrations', async () => {
  const f = await fixture(5);
  f.add(99);
  f.sql.exec("UPDATE evidence_objects SET object_key='users/owner-demo/harness-documents/report.pdf' WHERE rowid=1");
  const origins = ['harness_document', 'draft', 'internal_legal', 'derived_summary', 'original'] as const;
  f.context.describe = async pin => ({ origin: origins[Number(pin.objectId.at(-1))] });
  const job = await buildInventoryJob(f.context, assignment);
  assert.equal(parse(await job.readAuthorized()).count, 1);
});

test('applicant and active attorney are distinct scopes, revoke on assignment or consent changes', async () => {
  const f = await fixture(1);
  const own = await buildInventoryJob(f.context, assignment);
  f.tracker.actor = 'lawyer-demo';
  const assigned = await buildInventoryJob(f.context, assignment);
  assert.notEqual(own.scopeRef, assigned.scopeRef);
  await assert.rejects(own.readAuthorized(), safeError('DENIED'));
  f.sql.exec("UPDATE case_assignments SET attorney_id='another'");
  await assert.rejects(assigned.readPage(assigned.manifestRef, 0), safeError('DENIED'));
  f.tracker.actor = 'owner-demo';
  f.sql.exec("UPDATE account_storage_consents SET revoked_at='now'");
  await assert.rejects(own.readAuthorized(), safeError('DENIED'));
  f.sql.exec('DELETE FROM account_storage_consents');
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('DENIED'));
  assert.equal(f.sql.prepare('SELECT * FROM account_storage_consents').get(), undefined);
});

test('no role bypass, cross-case object, bad revision or identifiers in failures', async () => {
  const f = await fixture(1);
  f.tracker.actor = 'administrator';
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('DENIED'));
  assert.equal(f.tracker.reads, 0);
  f.tracker.actor = 'owner-demo';
  await assert.rejects(buildInventoryJob(f.context, { ...assignment, caseId: 'other' }), safeError('DENIED'));
  await assert.rejects(buildInventoryJob(f.context, { ...assignment, ownerId: 'other' }), safeError('BLOCKED'));
  await assert.rejects(buildInventoryJob(f.context, { ...assignment, revision: 7 }), safeError('STALE'));
  f.sql.exec("UPDATE evidence_objects SET owner_id='hidden-other'");
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('DENIED'));
});

test('pinned local transport bytes also consumed by Python', async () => {
  const data = readFileSync(new URL('../document-pipeline/tests/fixtures/context-v2.json', import.meta.url), 'utf8');
  assert.deepEqual(await transport(2, true), JSON.parse(data));
});

test('revocation during a catalog page stops protected lookups before publication', async () => {
  const f = await fixture(26);
  let descriptions = 0;
  f.context.describe = async () => { descriptions++; return { origin: 'original' }; };
  f.tracker.afterPage = () => f.sql.exec("UPDATE account_storage_consents SET revoked_at='now'");
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('DENIED'));
  assert.equal(descriptions, 0);
  assert.equal(f.stored.size, 0);
});

test('untrusted metadata and receipts for another version fail closed', async () => {
  const f = await fixture(1);
  f.context.describe = async () => ({ origin: 'original', excerpt: 'private-detail' });
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('BLOCKED'));
  f.context.describe = async () => ({ origin: 'original', receipt: {
    versionDigest: '0'.repeat(64), artifactRef: assignment.runRef, artifactDigest: '1'.repeat(64),
  } });
  await assert.rejects(buildInventoryJob(f.context, assignment), safeError('STALE'));
  assert.equal(f.stored.size, 0);
});
