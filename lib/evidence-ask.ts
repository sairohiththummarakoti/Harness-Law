/**
 * "Ask your evidence": the server side of the portal chat.
 *
 * The browser sends only a question (and optionally a folder). The SERVER decides whose
 * documents may be searched from the signed-in session, then invokes the `rag-ask` Lambda
 * (document-pipeline/src/ask_api.py) with SigV4-signed lambda:InvokeFunction.
 *
 *   applicant      -> only their own documents  (scope.user_ids = [sha256(userId)])
 *   attorney       -> their clients' documents  (not modelled in the portal yet; see clientIds)
 *   admin / owner  -> their own by default, or everyone when they choose "All users"
 *
 * S3 keys and the RAG index store users as sha256(portal user ID), the same hash
 * lib/evidence-storage.ts uses for users/<owner>/... so no new identifiers are introduced.
 */

export interface AskAwsConfig {
  functionName: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}
export type AskRole = 'applicant' | 'attorney' | 'admin' | 'owner';
export interface AskCitation {
  n: number; cited: boolean; file_id: string; file_name: string; case: string | null;
  source_key: string | null; pages: number[]; section: string; score: number; snippet: string;
  /** Portal evidence document ID (upload-<hash>) when the file belongs to the viewer's own case. */
  documentId?: string;
}
export interface AskResult { ok: true; found: boolean; answer: string; citations: AskCitation[]; model?: string }
export interface AskDependencies {
  getUser(): Promise<{ userId: string } | null>;
  /** Admin/owner role for this user, or null. Must come from the server's own records. */
  getAdminRole(user: { userId: string }): Promise<'admin' | 'owner' | null>;
  /** Attorney support: the client user IDs this user may search. Undefined = not an attorney. */
  clientIds?(user: { userId: string }): Promise<string[] | undefined>;
  config: AskAwsConfig | null;
  fetch?: typeof fetch;
  now?: () => number;
}

const MAX_QUESTION = 2000;
const FOLDER = /^[A-Za-z0-9._-]{1,80}$/;
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const error = (message: string, status: number, code: string) => json({ error: message, code }, status);

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  return hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}
async function hmac(key: Uint8Array, message: string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(message)));
}

/** SigV4-signed POST to the Lambda Invoke API. Returns the function's JSON result. */
export async function invokeLambda(config: AskAwsConfig, payload: unknown, runtime: { fetch?: typeof fetch; now?: () => number } = {}): Promise<unknown> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(config.functionName) || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(config.region)) throw new Error('rag-ask is not configured.');
  const host = `lambda.${config.region}.amazonaws.com`;
  const path = `/2015-03-31/functions/${config.functionName}/invocations`;
  const body = JSON.stringify(payload);
  const timestamp = new Date(runtime.now?.() ?? Date.now()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = timestamp.slice(0, 8);
  const digest = await sha256Hex(body);
  const headers: Record<string, string> = { 'content-type': 'application/json', host, 'x-amz-content-sha256': digest, 'x-amz-date': timestamp };
  if (config.sessionToken) headers['x-amz-security-token'] = config.sessionToken;
  const names = Object.keys(headers).sort();
  const canonical = ['POST', path, '', names.map(n => `${n}:${headers[n]}\n`).join(''), names.join(';'), digest].join('\n');
  const scope = `${date}/${config.region}/lambda/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n${await sha256Hex(canonical)}`;
  let key = await hmac(encoder.encode(`AWS4${config.secretAccessKey}`), date);
  for (const part of [config.region, 'lambda', 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  const sent = Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'host'));
  const response = await (runtime.fetch || fetch)(`https://${host}${path}`, {
    method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(60_000),
    headers: { ...sent, Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` },
  });
  const text = await response.text();
  if (!response.ok || response.headers.get('x-amz-function-error')) throw new Error(`rag-ask invoke failed (${response.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** Which users' documents this request may search. Never derived from the request body alone. */
export async function askScope(user: { userId: string }, deps: Pick<AskDependencies, 'getAdminRole' | 'clientIds'>, wantsAll: boolean): Promise<{ role: AskRole; scope: { all: true } | { user_ids: string[] } } | { denied: string }> {
  const own = await sha256Hex(user.userId);
  const adminRole = await deps.getAdminRole(user);
  if (adminRole) return { role: adminRole, scope: wantsAll ? { all: true } : { user_ids: [own] } };
  if (wantsAll) return { denied: 'Only administrators can search every user.' };
  const clients = await deps.clientIds?.(user);
  if (clients) return { role: 'attorney', scope: { user_ids: [own, ...await Promise.all(clients.map(id => sha256Hex(id)))] } };
  return { role: 'applicant', scope: { user_ids: [own] } };
}

export async function handleEvidenceAsk(request: Request, deps: AskDependencies): Promise<Response> {
  if (request.headers.get('origin') !== new URL(request.url).origin) return error('This request did not originate from this app.', 403, 'invalid_origin');
  const user = await deps.getUser();
  if (!user) return error('Sign in to ask about your evidence.', 401, 'unauthenticated');
  const expected = request.headers.get('X-Harness-Account');
  if (expected !== null && expected !== user.userId) return error('Your signed-in account changed. Reload this page.', 401, 'account_changed');
  let body: { question?: unknown; folder?: unknown; scope?: unknown };
  try { body = await request.json(); } catch { return error('Send a question.', 400, 'bad_request'); }
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question) return error('Ask a question.', 400, 'bad_request');
  if (question.length > MAX_QUESTION) return error(`Keep the question under ${MAX_QUESTION} characters.`, 400, 'bad_request');
  const folder = body.folder === undefined || body.folder === null || body.folder === '' ? null : body.folder;
  if (folder !== null && (typeof folder !== 'string' || !FOLDER.test(folder))) return error('Choose a valid folder.', 400, 'bad_request');
  if (!deps.config) return error('Evidence search is not configured yet.', 503, 'ask_unavailable');

  const decided = await askScope(user, deps, body.scope === 'all');
  if ('denied' in decided) return error(decided.denied, 403, 'forbidden');
  const actor = await sha256Hex(user.userId);
  let result: AskResult | { ok: false; error: string; message: string };
  try {
    result = await invokeLambda(deps.config, { question, scope: decided.scope, case: folder ?? undefined, actor: { id: actor, role: decided.role } }, deps) as typeof result;
  } catch (failure) {
    console.error('rag-ask invoke failed:', failure instanceof Error ? failure.message : failure);
    return error('Evidence search is temporarily unavailable. Please retry.', 503, 'ask_unavailable');
  }
  if (!result || result.ok !== true) {
    const failure = result as { error?: string; message?: string } | null;
    console.error('rag-ask returned an error:', failure?.error, failure?.message);
    return failure?.error === 'bad_request' ? error(failure.message || 'The question could not be searched.', 400, 'bad_request') : error('Evidence search is temporarily unavailable. Please retry.', 503, 'ask_unavailable');
  }
  // The portal's document ID is upload-<hash>, and rag-ask's file_id is that hash.
  const citations = result.citations.map(c => ({ ...c, documentId: c.file_id ? `upload-${c.file_id}` : undefined }));
  return json({ found: result.found, answer: result.answer, citations, role: decided.role, scope: 'all' in decided.scope ? 'all' : decided.scope.user_ids.length > 1 ? 'clients' : 'mine' });
}
