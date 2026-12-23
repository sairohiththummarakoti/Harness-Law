import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHarnessAction, handleHarnessDocuments, handleHarnessOpen, handleHarnessRequest, harnessPrefix } from '../lib/harness-documents.ts';
import { sha256Hex } from '../lib/evidence-ask.ts';

const S3 = { bucket: 'harnesslaw-prod-evidence', region: 'us-east-2', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' } as never;

test('lists only the signed-in user\'s documents with presigned links', async () => {
  const requested: string[] = [];
  const res = await handleHarnessDocuments({
    getUser: async () => ({ userId: 'google:alice' }), s3: S3,
    fetch: (async (url: string) => {
      requested.push(url);
      return Response.json({ documents: [
        { file: 'authorship-2026-12-16.pdf', title: 'Authorship of scholarly articles', criterion: 'scholarly_articles', createdAt: '2026-12-16T10:00:00Z', papers: 9, pages: 14 },
        { file: '../../other-user/secret.pdf', title: 'bad' },            // path tricks are dropped
        { file: 'notes.txt', title: 'bad' }] });
    }) as typeof fetch,
  });
  const body = await res.json() as { documents: { file: string; viewUrl: string; downloadUrl: string }[] };
  const owner = await sha256Hex('google:alice');
  assert.equal(await harnessPrefix('google:alice'), `users/${owner}/harness-documents`);
  assert.ok(requested[0].includes(`/users/${owner}/harness-documents/index.json`));
  assert.deepEqual(body.documents.map(d => d.file), ['authorship-2026-12-16.pdf']);
  assert.equal(body.documents[0].viewUrl, '/api/evidence/harness-documents?file=authorship-2026-12-16.pdf&mode=view');   // signed on click
  const open = await handleHarnessOpen(new Request('https://app.example' + body.documents[0].viewUrl), { getUser: async () => ({ userId: 'google:alice' }), s3: S3 });
  assert.equal(open.status, 302);
  const location = open.headers.get('Location')!;
  assert.ok(location.includes(`/users/${owner}/harness-documents/authorship-2026-12-16.pdf`) && location.includes('inline') && location.includes('X-Amz-Expires=300'));
  const download = await handleHarnessOpen(new Request('https://app.example' + body.documents[0].downloadUrl), { getUser: async () => ({ userId: 'google:alice' }), s3: S3 });
  assert.ok(download.headers.get('Location')!.includes('attachment'));
  assert.equal((await handleHarnessOpen(new Request('https://app.example/api/evidence/harness-documents?file=../x.pdf&mode=view'), { getUser: async () => ({ userId: 'u' }), s3: S3 })).status, 400);
  assert.equal((await handleHarnessOpen(new Request('https://app.example/api/evidence/harness-documents?file=a.pdf&mode=view'), { getUser: async () => null, s3: S3 })).status, 401);
});

test('no index yet means an empty list; signed out is 401', async () => {
  const empty = await handleHarnessDocuments({ getUser: async () => ({ userId: 'u' }), s3: S3, fetch: (async () => new Response('', { status: 404 })) as typeof fetch });
  assert.deepEqual(await empty.json(), { documents: [] });
  const out = await handleHarnessDocuments({ getUser: async () => null, s3: S3 });
  assert.equal(out.status, 401);
});

test('processing and failed requests are listed without links; a stuck one turns into failed', async () => {
  const res = await handleHarnessDocuments({
    getUser: async () => ({ userId: 'u' }), s3: S3, nowMs: Date.parse('2026-12-18T12:00:00Z'),
    fetch: (async () => Response.json({ documents: [
      { requestId: 'r1', status: 'processing', title: 'Authorship — K', createdAt: '2026-12-18T11:58:00Z', progress: 'Reading 12 papers' },
      { requestId: 'r2', status: 'processing', title: 'old', createdAt: '2026-12-18T10:00:00Z' },
      { requestId: 'r3', status: 'failed', title: 'x', error: 'No processed papers in this folder yet.' },
      { file: 'authorship-k.pdf', title: 'Authorship', status: 'ready' }] })) as typeof fetch,
  });
  const docs = (await res.json() as { documents: { status: string; viewUrl: string; progress?: string; error?: string }[] }).documents;
  assert.deepEqual(docs.map(d => d.status), ['processing', 'failed', 'failed', 'ready']);
  assert.equal(docs[0].viewUrl, '');
  assert.equal(docs[0].progress, 'Reading 12 papers');
  assert.match(docs[1].error!, /stopped/);
  assert.ok(docs[3].viewUrl.includes('file=authorship-k.pdf'));
});

test('a request writes one object under the signed-in user with the folder identities', async () => {
  const puts: { url: string; body: string }[] = [];
  const request = new Request('https://app.example/api/evidence/harness-documents', {
    method: 'POST', headers: { origin: 'https://app.example', 'Content-Type': 'application/json', 'X-Harness-Account': 'google:alice' },
    body: JSON.stringify({ caseId: 'case_1', folderId: 'f1', folderIds: ['f1', 'f2', '../bad'], folderName: 'Papers', beneficiary: 'Keshav Kaushik' }),
  });
  const res = await handleHarnessRequest(request, {
    getUser: async () => ({ userId: 'google:alice' }), s3: S3, randomId: () => '0b6a6c2e-1111-4222-8333-444455556666',
    fetch: (async (url: string, init: RequestInit) => { puts.push({ url, body: String(init.body) }); return new Response('', { status: 200 }); }) as typeof fetch,
  });
  assert.equal(res.status, 202);
  const owner = await sha256Hex('google:alice');
  assert.ok(puts[0].url.includes(`/users/${owner}/harness-requests/0b6a6c2e-1111-4222-8333-444455556666.json`));
  const body = JSON.parse(puts[0].body);
  assert.equal(body.folderIdentity, await sha256Hex(JSON.stringify(['case_1', 'f1'])));
  assert.deepEqual(body.folderIdentities, [body.folderIdentity, await sha256Hex(JSON.stringify(['case_1', 'f2']))]);
  assert.equal(body.beneficiary, 'Keshav Kaushik');
});

test('requests need the same origin, a signed-in matching account and a valid folder', async () => {
  const make = (headers: Record<string, string>, body: unknown) => new Request('https://app.example/api/evidence/harness-documents', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const deps = { getUser: async () => ({ userId: 'u' }), s3: S3, fetch: (async () => new Response('')) as typeof fetch };
  const good = { caseId: 'c', folderId: 'f', beneficiary: 'Keshav Kaushik' };
  assert.equal((await handleHarnessRequest(make({ origin: 'https://evil.example' }, good), deps)).status, 403);
  assert.equal((await handleHarnessRequest(make({ origin: 'https://app.example' }, good), { ...deps, getUser: async () => null })).status, 401);
  assert.equal((await handleHarnessRequest(make({ origin: 'https://app.example', 'X-Harness-Account': 'other' }, good), deps)).status, 401);
  assert.equal((await handleHarnessRequest(make({ origin: 'https://app.example' }, { ...good, beneficiary: '' }), deps)).status, 202);   // no name: still runs
  assert.equal((await handleHarnessRequest(make({ origin: 'https://app.example' }, { ...good, folderId: '../x' }), deps)).status, 400);
});

test('stop marks the running request and writes the cancel marker; remove drops finished rows only', async () => {
  const owner = await sha256Hex('u');
  let index = { documents: [
    { requestId: 'aaaaaaaa-1', status: 'processing', title: 'Running', progress: 'Reading 3 documents' },
    { requestId: 'bbbbbbbb-2', status: 'failed', title: 'Failed' },
    { file: 'harness-k.pdf', status: 'ready', title: 'Ready' }] } as { documents: Record<string, unknown>[] };
  const puts: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { puts.push(url.split('?')[0]); if (url.includes('index.json')) index = JSON.parse(String(init.body)); return new Response(''); }
    return Response.json(index);
  }) as typeof fetch;
  const call = (body: unknown) => handleHarnessAction(new Request('https://app.example/api/evidence/harness-documents', {
    method: 'PATCH', headers: { origin: 'https://app.example', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    { getUser: async () => ({ userId: 'u' }), s3: S3, fetch: fakeFetch });
  assert.equal((await call({ action: 'stop', requestId: 'aaaaaaaa-1' })).status, 200);
  assert.ok(puts[0].endsWith(`/users/${owner}/harness-requests/aaaaaaaa-1.cancel`));
  assert.equal(index.documents[0].status, 'cancelled');
  assert.equal((await call({ action: 'remove', requestId: 'bbbbbbbb-2' })).status, 200);
  assert.equal((await call({ action: 'remove', file: 'harness-k.pdf' })).status, 200);
  assert.deepEqual(index.documents.map(d => d.title), ['Running']);          // the stopped row stays until removed
  assert.equal((await call({ action: 'stop', requestId: '../../x' })).status, 400);
  assert.equal((await call({ action: 'remove', file: '../other.pdf' })).status, 400);
});
