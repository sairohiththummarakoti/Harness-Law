import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHarnessDocuments, harnessPrefix } from '../lib/harness-documents.ts';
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
  assert.ok(body.documents[0].viewUrl.includes('inline') && body.documents[0].downloadUrl.includes('attachment'));
});

test('no index yet means an empty list; signed out is 401', async () => {
  const empty = await handleHarnessDocuments({ getUser: async () => ({ userId: 'u' }), s3: S3, fetch: (async () => new Response('', { status: 404 })) as typeof fetch });
  assert.deepEqual(await empty.json(), { documents: [] });
  const out = await handleHarnessDocuments({ getUser: async () => null, s3: S3 });
  assert.equal(out.status, 401);
});
