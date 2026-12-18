import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyCase, type CaseState, type Evidence } from '../lib/model.ts';
import { handleDirectUpload } from '../lib/evidence-direct-upload.ts';
import { handleEvidenceRead, type EvidenceObjectRow, type EvidenceStorageDependencies } from '../lib/evidence-storage.ts';
import { MAX_FILE_BYTES } from '../lib/validation.ts';

const OWNER = 'google:applicant';
const S3 = { bucket: 'harnesslaw-prod-evidence', region: 'us-east-2', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' };
const ORIGIN = 'https://app.example';

async function sha256(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), b => b.toString(16).padStart(2, '0')).join('');
}
const b64 = (hex: string) => btoa(String.fromCharCode(...hex.match(/../g)!.map(h => parseInt(h, 16))));

function fixture() {
  const initial = createEmptyCase(); initial.id = 'case-current'; initial.consent = true;
  initial.folders = [{ id: 'papers', name: 'Papers', parentId: null }];
  const cases = new Map<string, CaseState>([[OWNER, initial]]);
  const objects = new Map<string, EvidenceObjectRow>();
  const s3 = new Map<string, { bytes: Uint8Array; meta: string; checksum: string; version: string }>();
  let versions = 0, saves = 0, failSaves = 0;
  const keyOf = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));
  // fake S3 behind presigned URLs: PUT (browser), HEAD and GET (portal)
  const fakeFetch = (async (url: string, init: RequestInit = {}) => {
    const key = keyOf(url), method = init.method ?? 'GET', headers = new Headers(init.headers);
    if (method === 'PUT') {
      if (s3.has(key) && headers.get('if-none-match') === '*') return new Response('', { status: 412 });
      const bytes = new Uint8Array(init.body as ArrayBuffer);
      if (b64(await sha256(bytes)) !== headers.get('x-amz-checksum-sha256')) return new Response('BadDigest', { status: 400 });
      s3.set(key, { bytes, meta: headers.get('x-amz-meta-sha256')!, checksum: headers.get('x-amz-checksum-sha256')!, version: `v${++versions}` });
      return new Response('', { status: 200 });
    }
    const obj = s3.get(key);
    if (!obj) return new Response('', { status: 404 });
    const common = { 'x-amz-version-id': obj.version, 'x-amz-meta-sha256': obj.meta, 'x-amz-checksum-sha256': obj.checksum };
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { ...common, 'content-length': String(obj.bytes.length) } });
    const range = headers.get('range')?.match(/bytes=0-(\d+)/);
    return new Response((range ? obj.bytes.slice(0, Number(range[1]) + 1) : obj.bytes).buffer as ArrayBuffer, { status: range ? 206 : 200, headers: common });
  }) as typeof fetch;
  const deps: EvidenceStorageDependencies = {
    getUser: async () => ({ userId: OWNER }),
    repository: {
      async readCase(ownerId) { return structuredClone(cases.get(ownerId) ?? null); },
      async readObject(ownerId, caseId, id) { const row = objects.get(id); return row && row.ownerId === ownerId && row.caseId === caseId ? structuredClone(row) : null; },
      async registerObject(row, expectedRevision) {
        const current = cases.get(row.ownerId);
        if (!objects.has(row.id) && current?.id === row.caseId && current.revision === expectedRevision) objects.set(row.id, structuredClone(row));
        return structuredClone(objects.get(row.id) ?? null);
      },
      async saveCase(ownerId, caseId, expectedRevision, state) {
        saves++;
        if (failSaves > 0) { failSaves--; const c = cases.get(ownerId)!; cases.set(ownerId, { ...c, revision: c.revision + 1 }); return false; }   // someone else saved first
        const current = cases.get(ownerId);
        if (!current || current.id !== caseId || current.revision !== expectedRevision) return false;
        cases.set(ownerId, structuredClone(state)); return true;
      },
    },
    store: { uploadBackend: 's3', async putIfAbsent() { throw new Error('not used'); }, async get() { throw new Error('not used'); } },
    direct: {
      s3: S3, fetch: fakeFetch,
      catalog: {
        async read() { return null; },
        async pinS3Version(row, version, hash) { const r = objects.get(row.id)!; r.metadata.storageVersion = version; r.metadata.contentHash = hash; r.metadata.storageVersions = [version]; },
        async pinR2Backend() {}, async markS3VersionDeleted() {},
      },
    },
  };
  return { deps, cases, objects, s3, fakeFetch, saves: () => saves, failNextSaves: (n: number) => { failSaves = n; } };
}

async function upload(f: ReturnType<typeof fixture>, bytes: Uint8Array, name: string, uploadId: string, folderId: string | null = 'papers', opts: { skipPut?: boolean } = {}) {
  const sha = await sha256(bytes);
  const fields = { caseId: 'case-current', uploadId, name, size: bytes.length, sha256: sha, folderId };
  const call = (step: string, extra = {}) => handleDirectUpload(new Request(`${ORIGIN}/api/evidence/direct`, {
    method: 'POST', headers: { origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ step, ...fields, ...extra }) }), f.deps);
  const started = await call('start');
  const s = await started.json() as { uploadUrl?: string; headers?: Record<string, string>; error?: string };
  if (!started.ok) return { started, completed: null as Response | null };
  if (!opts.skipPut) await f.fakeFetch(s.uploadUrl!, { method: 'PUT', headers: s.headers, body: bytes.buffer as ArrayBuffer });
  return { started, startBody: s, completed: await call('complete') };
}

const pdf = (n: number) => { const b = new Uint8Array(n); b.set(new TextEncoder().encode('%PDF-1.7\n')); return b; };
const id = (i: number) => `4a752850-571d-4e35-a823-4ef193a7a${String(i).padStart(3, '0')}`;

test('a 60 MB PDF goes straight to S3 with its SHA-256 pinned, then is attached to its folder', async () => {
  const f = fixture();
  const bytes = pdf(60 * 1024 * 1024);
  const { startBody, completed } = await upload(f, bytes, 'big-scan.pdf', id(1));
  assert.ok(startBody!.uploadUrl!.includes('X-Amz-SignedHeaders=content-type%3Bhost%3Bif-none-match%3Bx-amz-checksum-sha256%3Bx-amz-meta-sha256'));
  assert.ok(startBody!.uploadUrl!.startsWith('https://harnesslaw-prod-evidence.s3.us-east-2.amazonaws.com/users/'));
  assert.equal(completed!.status, 201);
  const body = await completed!.json() as { document: Evidence; state: CaseState; revision: number };
  assert.equal(body.document.bytes, bytes.length);
  assert.equal(body.document.folderId, 'papers');
  assert.equal(f.cases.get(OWNER)!.documents.length, 1);
  const row = [...f.objects.values()][0];
  assert.equal(row.metadata.storageVersion, 'v1');
  assert.ok(row.objectKey.startsWith('s3:users/') && row.objectKey.includes('/Papers/files/'));
});

test('uploads finishing at the same time are all attached (each save lands on the latest revision)', async () => {
  const f = fixture();
  f.failNextSaves(2);                                      // two saves lose a race first
  const results = await Promise.all([1, 2, 3, 4].map(i => upload(f, pdf(1000 + i), `p${i}.pdf`, id(10 + i))));
  assert.deepEqual(results.map(r => r.completed!.status), [201, 201, 201, 201]);
  assert.equal(f.cases.get(OWNER)!.documents.length, 4);
});

test('the stored bytes must be the reserved bytes, and content checks still apply', async () => {
  const f = fixture();
  const good = pdf(5000);
  const sha = await sha256(good);
  // start with one file's hash, then put different bytes: S3 rejects the checksum, complete finds nothing
  const fields = { caseId: 'case-current', uploadId: id(20), name: 'a.pdf', size: good.length, sha256: sha, folderId: 'papers' };
  const start = await (await handleDirectUpload(new Request(`${ORIGIN}/api/evidence/direct`, { method: 'POST', headers: { origin: ORIGIN }, body: JSON.stringify({ step: 'start', ...fields }) }), f.deps)).json() as { uploadUrl: string; headers: Record<string, string> };
  const evil = pdf(5000); evil[100] = 1;
  assert.equal((await f.fakeFetch(start.uploadUrl, { method: 'PUT', headers: start.headers, body: evil.buffer as ArrayBuffer })).status, 400);
  const done = await handleDirectUpload(new Request(`${ORIGIN}/api/evidence/direct`, { method: 'POST', headers: { origin: ORIGIN }, body: JSON.stringify({ step: 'complete', ...fields }) }), f.deps);
  assert.equal(done.status, 409);
  assert.equal(f.cases.get(OWNER)!.documents.length, 0);
  // an executable renamed to .pdf is refused after upload, like the classic path
  const exe = new Uint8Array(3000); exe[0] = 0x4d; exe[1] = 0x5a;
  const r = await upload(f, exe, 'tool.pdf', id(21));
  assert.equal(r.completed!.status, 422);
  assert.equal(f.cases.get(OWNER)!.documents.length, 0);
});

test('limits: 100 MB for documents, 20 MB for text files; same origin only', async () => {
  const f = fixture();
  const call = (body: object, origin = ORIGIN) => handleDirectUpload(new Request(`${ORIGIN}/api/evidence/direct`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) }), f.deps);
  const base = { step: 'start', caseId: 'case-current', uploadId: id(30), sha256: 'a'.repeat(64), folderId: null };
  assert.equal((await call({ ...base, name: 'x.pdf', size: 101 * 1024 * 1024 })).status, 413);
  assert.equal((await call({ ...base, name: 'x.csv', size: 21 * 1024 * 1024 })).status, 413);
  assert.equal((await call({ ...base, name: 'x.pdf', size: 99 * 1024 * 1024 })).status, 200);
  assert.equal((await call({ ...base, uploadId: id(31), name: 'x.pdf', size: 10 }, 'https://evil.example')).status, 403);
  assert.equal((await call({ ...base, uploadId: id(32), name: 'x.exe', size: 10 })).status, 400);
});

test('retrying start or complete is safe (idempotent)', async () => {
  const f = fixture();
  const bytes = pdf(4096);
  const first = await upload(f, bytes, 'same.pdf', id(40));
  assert.equal(first.completed!.status, 201);
  const again = await upload(f, bytes, 'same.pdf', id(40), 'papers', { skipPut: true });
  assert.equal(again.started.status, 200);
  assert.equal(again.completed!.status, 200);                // already attached: returned, not duplicated
  assert.equal(f.cases.get(OWNER)!.documents.length, 1);
});

test('opening a file over 20 MB redirects to a presigned, version-pinned S3 link', async () => {
  const f = fixture();
  const bytes = pdf(MAX_FILE_BYTES + 1);
  const { completed } = await upload(f, bytes, 'large.pdf', id(50));
  const doc = (await completed!.json() as { document: Evidence }).document;
  const res = await handleEvidenceRead(new Request(`${ORIGIN}/api/evidence?caseId=case-current&objectId=${doc.objectId}`), f.deps);
  assert.equal(res.status, 302);
  const location = res.headers.get('Location')!;
  assert.ok(location.includes('versionId=v1') && location.includes('large.pdf'));
});

test('with Transfer Acceleration on, the browser uploads to the S3 edge endpoint', async () => {
  const f = fixture();
  f.deps.direct!.accelerate = true;
  const { startBody, completed } = await upload(f, pdf(2048), 'fast.pdf', id(60));
  assert.ok(startBody!.uploadUrl!.startsWith('https://harnesslaw-prod-evidence.s3-accelerate.amazonaws.com/users/'));
  assert.ok(startBody!.uploadUrl!.includes('us-east-2%2Fs3%2Faws4_request'));
  assert.equal(completed!.status, 201);
});

test('long file names keep their extension in the S3 key', async () => {
  const { fileSlug } = await import('../lib/evidence-storage.ts');
  const long = "O'Reilly-AI-Powered-Business-Intelligence_Improve-Forecasts-and-Decision-Making-with-Machine-Learning.pdf";
  const slug = fileSlug(long);
  assert.ok(slug.endsWith('.pdf') && slug.length <= 80, slug);
  assert.equal(fileSlug('short name.PDF'), 'short-name.pdf');
  assert.equal(fileSlug('no-extension'), 'no-extension');
  const f = fixture();
  await upload(f, pdf(1024), long, id(70));
  assert.ok([...f.objects.values()][0].objectKey.endsWith('.pdf'));
});
