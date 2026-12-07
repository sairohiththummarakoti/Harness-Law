import test from 'node:test';
import assert from 'node:assert/strict';
import { askScope, handleEvidenceAsk, invokeLambda, sha256Hex, type AskDependencies } from '../lib/evidence-ask.ts';

const CONFIG = { functionName: 'rag-ask', region: 'us-east-2', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', sessionToken: 'tok' };
const URL_ = 'https://harness.example/api/evidence/ask';
const FILE = 'c'.repeat(64);

function ask(body: unknown, headers: Record<string, string> = {}) {
  return new Request(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://harness.example', ...headers }, body: JSON.stringify(body) });
}
function deps(overrides: Partial<AskDependencies> = {}) {
  const sent: { payload?: Record<string, unknown>; url?: string } = {};
  const d: AskDependencies = {
    getUser: async () => ({ userId: 'google:alice' }),
    getAdminRole: async () => null,
    config: CONFIG,
    fetch: (async (url: string, init: RequestInit) => {
      sent.url = url; sent.payload = JSON.parse(String(init.body));
      return Response.json({ ok: true, found: true, answer: 'Alice won the award [1].', citations: [{ n: 1, cited: true, file_id: FILE, file_name: 'award.pdf', case: 'Awards', source_key: null, pages: [1], section: '', score: 0.8, snippet: 'x' }] });
    }) as typeof fetch,
    ...overrides,
  };
  return { d, sent };
}

test('SigV4 signature matches botocore for the Lambda Invoke API', async () => {
  let headers: Record<string, string> = {};
  let redirect: RequestRedirect | undefined;
  await invokeLambda(CONFIG, { question: 'q' }, { now: () => Date.UTC(2026, 11, 4, 10, 0, 0), fetch: (async (_url: string, init: RequestInit) => { headers = init.headers as Record<string, string>; redirect = init.redirect; return new Response('{"ok":true}'); }) as typeof fetch });
  // Cloudflare Workers reject redirect: 'error'; the rest of the portal uses 'manual' too.
  assert.equal(redirect, 'manual');
  // Expected value produced by botocore.auth.SigV4Auth for the same request and clock.
  assert.match(headers.Authorization, /Credential=AKIDEXAMPLE\/20261204\/us-east-2\/lambda\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=701004cde5a9822e125ff6368d1feef9575cd0805c4b9ebe7370df144d36217d$/);
});

test('an applicant only searches their own hashed user ID', async () => {
  const { d, sent } = deps();
  const response = await handleEvidenceAsk(ask({ question: 'Which awards?' }), d);
  assert.equal(response.status, 200);
  const own = await sha256Hex('google:alice');
  assert.deepEqual(sent.payload?.scope, { user_ids: [own] });
  assert.deepEqual(sent.payload?.actor, { id: own, role: 'applicant' });
  assert.equal(sent.url, 'https://lambda.us-east-2.amazonaws.com/2015-03-31/functions/rag-ask/invocations');
  const body = await response.json() as { citations: { documentId: string }[]; scope: string };
  assert.equal(body.citations[0].documentId, `upload-${FILE}`);
  assert.equal(body.scope, 'mine');
});

test('a body asking for everyone is refused unless the server says admin', async () => {
  const { d, sent } = deps();
  const refused = await handleEvidenceAsk(ask({ question: 'q', scope: 'all' }), d);
  assert.equal(refused.status, 403);
  assert.equal(sent.payload, undefined);
  const admin = deps({ getAdminRole: async () => 'owner' });
  assert.equal((await handleEvidenceAsk(ask({ question: 'q', scope: 'all' }), admin.d)).status, 200);
  assert.deepEqual(admin.sent.payload?.scope, { all: true });
  assert.deepEqual(admin.sent.payload?.actor, { id: await sha256Hex('google:alice'), role: 'owner' });
});

test('attorneys search themselves plus their clients', async () => {
  const result = await askScope({ userId: 'google:lawyer' }, { getAdminRole: async () => null, clientIds: async () => ['google:alice', 'password:bob'] }, false);
  assert.deepEqual(result, { role: 'attorney', scope: { user_ids: [await sha256Hex('google:lawyer'), await sha256Hex('google:alice'), await sha256Hex('password:bob')] } });
});

test('requests are checked before anything is searched', async () => {
  const { d, sent } = deps();
  assert.equal((await handleEvidenceAsk(ask({ question: 'q' }, { Origin: 'https://evil.example' }), d)).status, 403);
  assert.equal((await handleEvidenceAsk(ask({ question: '  ' }), d)).status, 400);
  assert.equal((await handleEvidenceAsk(ask({ question: 'q', folder: '../x' }), d)).status, 400);
  assert.equal((await handleEvidenceAsk(ask({ question: 'q' }, { 'X-Harness-Account': 'google:other' }), d)).status, 401);
  assert.equal((await handleEvidenceAsk(ask({ question: 'q' }), { ...d, getUser: async () => null })).status, 401);
  assert.equal((await handleEvidenceAsk(ask({ question: 'q' }), { ...d, config: null })).status, 503);
  assert.equal(sent.payload, undefined);
});

test('Lambda failures become a retryable 503 without leaking details', async () => {
  const { d } = deps({ fetch: (async () => new Response('{"errorMessage":"boom"}', { headers: { 'X-Amz-Function-Error': 'Unhandled' } })) as typeof fetch });
  const response = await handleEvidenceAsk(ask({ question: 'q' }), d);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Evidence search is temporarily unavailable. Please retry.', code: 'ask_unavailable' });
});
