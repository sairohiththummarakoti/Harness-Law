import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { buildInventoryJob, type InventoryContext } from '../../lib/context-management/inventory.ts';
import { sha256Hex } from '../../lib/evidence-ask.ts';
import { createEmptyCase, type Evidence } from '../../lib/model.ts';

export const assignment = {
  schemaVersion: 'context.v2', runRef: 'ref_' + '1'.repeat(32), correlationId: 'ref_' + '2'.repeat(32),
  caseId: 'case-demo', revision: 8, requestRevision: 1, criterion: 'C04', stage: 'context',
  folderId: null, policy: null, configDigest: 'e'.repeat(64),
};

export async function fixture(count: number) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    CREATE TABLE cases(owner_id TEXT, case_id TEXT, revision INTEGER, state_json TEXT);
    CREATE TABLE account_storage_consents(owner_id TEXT, policy_version TEXT, recorded_at TEXT, accepted_at TEXT, revoked_at TEXT);
    CREATE TABLE attorneys(id TEXT, user_id TEXT, name TEXT, email TEXT, status TEXT);
    CREATE TABLE case_assignments(id TEXT, attorney_id TEXT, owner_id TEXT, case_id TEXT, assigned_at INTEGER, status TEXT);
    CREATE TABLE evidence_objects(id TEXT PRIMARY KEY, owner_id TEXT, case_id TEXT, object_key TEXT, metadata_json TEXT, deleted_at TEXT);
    INSERT INTO account_storage_consents VALUES ('owner-demo','policy','t','t',NULL);
    INSERT INTO attorneys VALUES ('attorney','lawyer-demo','Test','','active');
    INSERT INTO case_assignments VALUES ('a','attorney','owner-demo','case-demo',1,'active');
  `);
  const state = createEmptyCase();
  state.id = assignment.caseId;
  state.revision = assignment.revision;
  state.consent = true;
  state.folders = [
    { id: 'outer', parentId: null, name: 'Outer' },
    { id: 'inner', parentId: 'outer', name: 'Inner' },
    { id: 'deep', parentId: 'inner', name: 'Deep', origin: 'external', connectionId: 'drive' },
  ];
  const owner = await sha256Hex('owner-demo');
  function add(i: number) {
    const id = 'upload-' + i.toString(16).padStart(64, '0');
    const doc: Evidence = { id, objectId: id, name: 'private-name.pdf', bytes: 100, kind: 'PDF',
      folderId: ['outer', 'deep', null][i % 3], sample: false, status: 'needs_attention', language: '',
      excerpt: 'private-original-text', version: 1, pages: 0, associations: [], exhibit: '', uploadedAt: '2026-01-01T00:00:00Z' };
    const meta = { ...doc, storageBackend: 's3', contentHash: 'c'.repeat(64), storageVersion: 'v1',
      uploadReplacementSourceId: null, excerpt: 'private-derived-text' };
    const key = 's3:users/' + owner + '/Old-folder/files/' + 'a'.repeat(64) + '/' + id + '-private-name.pdf';
    sql.prepare("INSERT INTO evidence_objects VALUES (?, 'owner-demo','case-demo',?,?,NULL)").run(id, key, JSON.stringify(meta));
    return doc;
  }
  state.documents = Array.from({ length: count }, (_, i) => add(i));
  function save() {
    sql.exec('DELETE FROM cases');
    sql.prepare("INSERT INTO cases VALUES ('owner-demo',?,?,?)").run(state.id, state.revision, JSON.stringify(state));
  }
  save();
  const stored = new Map<string, readonly string[]>();
  const tracker = { reads: 0, actor: 'owner-demo', afterPage: () => {} };
  const context: InventoryContext = {
    ownerId: 'owner-demo',
    async getUser() {
      return { userId: tracker.actor, displayName: '', email: '', fullName: null, provider: 'password' };
    },
    db: {
      prepare(query: string) {
        if (!query.trim().startsWith('SELECT')) throw Error('write_attempt');
        return { bind(...args: SQLInputValue[]) {
          const stmt = sql.prepare(query);
          return {
            async first() { return stmt.get(...args) ?? null; },
            async all() {
              const results = stmt.all(...args);
              tracker.reads++;
              tracker.afterPage();
              return { results };
            },
          };
        } };
      },
    } as unknown as D1Database,
    store: {
      async putIfAbsent(key, pages) {
        if (stored.has(key) && JSON.stringify(stored.get(key)) !== JSON.stringify(pages)) throw Error('collision');
        stored.set(key, pages);
      },
      async read(key, offset) { return stored.get(key)?.[offset / 25] ?? null; },
    },
    async describe({ versionDigest }) {
      return { origin: 'original', receipt: { versionDigest, artifactRef: 'ref_' + versionDigest.slice(0, 32),
        artifactDigest: 'f'.repeat(64) } };
    },
  };
  return { context, sql, add, state, owner, stored, tracker, save };
}

export async function transport(count: number, pending = false, criterion = 'C04', version = 'v1') {
  const f = await fixture(count);
  if (pending) f.sql.exec("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.processingStatus','extracting') WHERE rowid=1");
  f.sql.prepare("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.storageVersion',?) WHERE rowid=1").run(version);
  const job = await buildInventoryJob(f.context, { ...assignment, criterion });
  const pages = [];
  for (let offset = 0; offset < count; offset += 25)
    pages.push(new TextDecoder().decode(await job.readPage(job.manifestRef, offset)));
  return { message: new TextDecoder().decode(job.message), binding: await job.resolveRun(assignment.runRef), digest: job.digest,
    header: new TextDecoder().decode(await job.readAuthorized()), pages };
}
