/**
 * Harness documents: PDFs generated for an applicant from their own evidence (for example the
 * authorship section of an EB-1A petition), written by the document pipeline to
 *   users/<sha256(userId)>/harness-documents/index.json   (list, newest first)
 *   users/<sha256(userId)>/harness-documents/<file>.pdf
 * The key prefix is computed on the server from the signed-in user only, so a user can never
 * reach another user's documents. The listing returns short-lived presigned links.
 *
 * A new document is requested for one evidence folder by writing
 *   users/<sha256(userId)>/harness-requests/<request id>.json
 * which reaches evidence-worker through the bucket's users/ notification (src/harness_job.py).
 * While it runs, index.json holds the request with status "processing" (then "ready" or "failed").
 */
import type { S3Config } from './integrations/provider-contracts.ts';
import { sha256Hex } from './evidence-ask.ts';
import { presignS3GetUrl, presignS3PutUrl } from './storage/s3-presign.ts';

export type HarnessDocumentStatus = 'ready' | 'processing' | 'failed' | 'cancelled';
export type HarnessDocument = {
  file: string; title: string; criterion: string; createdAt: string; papers: number; pages: number;
  viewUrl: string; downloadUrl: string;
  status: HarnessDocumentStatus; requestId?: string; folder?: string; progress?: string; error?: string;
};
export type HarnessDocumentsDeps = {
  getUser(): Promise<{ userId: string } | null>;
  s3: S3Config | null;
  fetch?: typeof fetch;
  nowMs?: number;
};

const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.pdf$/;
const ID = /^[A-Za-z0-9_:.-]{1,128}$/;
const STALE_MS = 20 * 60 * 1000;                          // the worker Lambda stops after 15 minutes
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function harnessPrefix(userId: string): Promise<string> {
  return `users/${await sha256Hex(userId)}/harness-documents`;
}

export async function handleHarnessDocuments(deps: HarnessDocumentsDeps): Promise<Response> {
  const user = await deps.getUser();
  if (!user) return json({ error: 'Sign in to see your Harness documents.', code: 'session_expired' }, 401);
  if (!deps.s3) return json({ error: 'Document storage is not configured.', code: 's3_unconfigured' }, 503);
  const prefix = await harnessPrefix(user.userId);
  const doFetch = deps.fetch ?? fetch;
  const index = await presignS3GetUrl(deps.s3, { key: `${prefix}/index.json`, expiresInSeconds: 60, nowMs: deps.nowMs });
  const response = await doFetch(index.url);
  if (response.status === 404 || response.status === 403) return json({ documents: [] });   // none generated yet
  if (!response.ok) return json({ error: 'Your Harness documents could not be loaded.' }, 502);
  let entries: unknown;
  try { entries = (await response.json() as { documents?: unknown }).documents; } catch { entries = []; }
  const documents: HarnessDocument[] = [];
  const text = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : undefined;
  for (const raw of Array.isArray(entries) ? entries.slice(0, 50) : []) {
    const e = raw as Record<string, unknown>;
    const file = typeof e.file === 'string' ? e.file : '';
    const status: HarnessDocumentStatus = e.status === 'processing' || e.status === 'failed' || e.status === 'cancelled' ? e.status : 'ready';
    const extra = { requestId: text(e.requestId, 64), folder: text(e.folder, 80), progress: text(e.progress, 120), error: text(e.error, 300) };
    if (status !== 'ready') {                             // still running, or failed: nothing to sign yet
      const startedMs = Date.parse(typeof e.createdAt === 'string' ? e.createdAt : '');
      const stale = status === 'processing' && Number.isFinite(startedMs) && (deps.nowMs ?? Date.now()) - startedMs > STALE_MS;
      documents.push({
        file: '', title: typeof e.title === 'string' ? e.title.slice(0, 200) : 'Harness document',
        criterion: text(e.criterion, 120) ?? '', createdAt: text(e.createdAt, 40) ?? '', papers: 0, pages: 0,
        viewUrl: '', downloadUrl: '', ...extra,
        status: stale ? 'failed' : status, ...(stale ? { error: 'This request stopped before it finished. Please try again.' } : {}),
      });
      continue;
    }
    if (!FILE.test(file)) continue;                       // never sign anything but a plain PDF name
    const title = typeof e.title === 'string' ? e.title.slice(0, 200) : file;
    // Links point back to the portal, which signs a fresh S3 link on every click: a page left open for hours
    // never serves an expired link ("Request has expired").
    const link = (mode: 'view' | 'download') => `/api/evidence/harness-documents?file=${encodeURIComponent(file)}&mode=${mode}`;
    const view = { url: link('view') }, download = { url: link('download') };
    documents.push({
      file, title, criterion: typeof e.criterion === 'string' ? e.criterion.slice(0, 120) : '',
      createdAt: typeof e.createdAt === 'string' ? e.createdAt : '',
      papers: Number.isFinite(e.papers) ? Number(e.papers) : 0, pages: Number.isFinite(e.pages) ? Number(e.pages) : 0,
      viewUrl: view.url, downloadUrl: download.url, status, ...extra,
    });
  }
  return json({ documents });
}

export type HarnessRequestDeps = HarnessDocumentsDeps & { randomId?: () => string };

/** POST { caseId, folderId, folderIds?, folderName, beneficiary? }: start a Harness document for one evidence
 * folder (folderIds: that folder and its sub-folders, so a folder uploaded with its structure is read whole). */
export async function handleHarnessRequest(request: Request, deps: HarnessRequestDeps): Promise<Response> {
  if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'This request did not originate from this app.', code: 'invalid_origin' }, 403);
  const user = await deps.getUser();
  if (!user) return json({ error: 'Sign in to create a Harness document.', code: 'session_expired' }, 401);
  const expected = request.headers.get('X-Harness-Account');
  if (expected !== null && expected !== user.userId) return json({ error: 'Your signed-in account changed. Reload this page.', code: 'account_changed' }, 401);
  if (!deps.s3) return json({ error: 'Document storage is not configured.', code: 's3_unconfigured' }, 503);
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: 'Choose a folder.', code: 'bad_request' }, 400); }
  const caseId = typeof body.caseId === 'string' ? body.caseId : '';
  const folderId = body.folderId === null || body.folderId === undefined || body.folderId === '' ? null : body.folderId;
  const beneficiary = typeof body.beneficiary === 'string' ? body.beneficiary.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (!ID.test(caseId) || (folderId !== null && (typeof folderId !== 'string' || !ID.test(folderId)))) return json({ error: 'Choose a valid folder.', code: 'bad_request' }, 400);
  // optional: the profile name, used to find the applicant in bylines; without it the document still runs
  const applicant = beneficiary.length <= 80 && /^[\p{L}\p{M} .,'-]*$/u.test(beneficiary) ? beneficiary : '';
  const folderName = typeof body.folderName === 'string' ? body.folderName.slice(0, 80) : '';
  const extra = Array.isArray(body.folderIds) ? body.folderIds.filter((id): id is string => typeof id === 'string' && ID.test(id)).slice(0, 50) : [];
  // Same folder identity the evidence uploads use (lib/evidence-storage.ts): sha256([case ID, folder ID]).
  const folderIdentity = await sha256Hex(JSON.stringify([caseId, folderId]));
  const folderIdentities = [...new Set([folderIdentity, ...await Promise.all(extra.map(id => sha256Hex(JSON.stringify([caseId, id]))))])];
  const owner = await sha256Hex(user.userId);
  const requestId = (deps.randomId ?? (() => crypto.randomUUID()))();
  const key = `users/${owner}/harness-requests/${requestId}.json`;
  const put = await presignS3PutUrl(deps.s3, { key, contentType: 'application/json', expiresInSeconds: 60, nowMs: deps.nowMs });
  const doFetch = deps.fetch ?? fetch;
  const saved = await doFetch(put.url, { method: 'PUT', headers: put.headers,
    body: JSON.stringify({ requestId, folderIdentity, folderIdentities, folderName, beneficiary: applicant, requestedAt: new Date(deps.nowMs ?? Date.now()).toISOString() }) });
  if (!saved.ok) return json({ error: 'The request could not be sent. Please try again.', code: 'storage_error' }, 502);
  return json({ requestId }, 202);
}

const REQUEST_ID = /^[0-9a-f-]{8,64}$/;

/** PATCH { action: 'stop', requestId } | { action: 'remove', requestId? , file? }
 * stop:   writes <request>.cancel next to the request (the worker checks it between steps) and marks the row stopped
 * remove: takes a finished, failed or stopped row off the list (index.json); the PDF itself stays in storage */
export async function handleHarnessAction(request: Request, deps: HarnessDocumentsDeps): Promise<Response> {
  if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'This request did not originate from this app.', code: 'invalid_origin' }, 403);
  const user = await deps.getUser();
  if (!user) return json({ error: 'Sign in to manage your Harness documents.', code: 'session_expired' }, 401);
  const expected = request.headers.get('X-Harness-Account');
  if (expected !== null && expected !== user.userId) return json({ error: 'Your signed-in account changed. Reload this page.', code: 'account_changed' }, 401);
  if (!deps.s3) return json({ error: 'Document storage is not configured.', code: 's3_unconfigured' }, 503);
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: 'Choose a document.', code: 'bad_request' }, 400); }
  const action = body.action, requestId = typeof body.requestId === 'string' ? body.requestId : '', file = typeof body.file === 'string' ? body.file : '';
  if ((action !== 'stop' && action !== 'remove') || (requestId && !REQUEST_ID.test(requestId)) || (file && !FILE.test(file)) || (!requestId && !file) || (action === 'stop' && !requestId))
    return json({ error: 'Choose a document.', code: 'bad_request' }, 400);
  const owner = await sha256Hex(user.userId);
  const doFetch = deps.fetch ?? fetch;
  const put = async (key: string, text: string) => {
    const signed = await presignS3PutUrl(deps.s3!, { key, contentType: 'application/json', expiresInSeconds: 60, nowMs: deps.nowMs });
    return doFetch(signed.url, { method: 'PUT', headers: signed.headers, body: text });
  };
  if (action === 'stop' && !(await put(`users/${owner}/harness-requests/${requestId}.cancel`, '{}')).ok)
    return json({ error: 'Stop could not be sent. Please try again.', code: 'storage_error' }, 502);
  const indexKey = `users/${owner}/harness-documents/index.json`;
  const got = await doFetch((await presignS3GetUrl(deps.s3, { key: indexKey, expiresInSeconds: 60, nowMs: deps.nowMs })).url);
  if (!got.ok) return json({ ok: true });                              // nothing listed yet: the stop marker is enough
  let index: { documents?: Record<string, unknown>[] };
  try { index = await got.json() as typeof index; } catch { index = { documents: [] }; }
  const docs = Array.isArray(index.documents) ? index.documents : [];
  const matches = (d: Record<string, unknown>) => (requestId && d.requestId === requestId) || (file && d.file === file);
  index.documents = action === 'remove'
    ? docs.filter(d => !(matches(d) && d.status !== 'processing'))     // a running one is stopped first, not hidden
    : docs.map(d => matches(d) && d.status === 'processing' ? { ...d, status: 'cancelled', error: 'Stopped.', progress: undefined } : d);
  if (!(await put(indexKey, JSON.stringify(index, null, 1))).ok) return json({ error: 'The list could not be updated. Please try again.', code: 'storage_error' }, 502);
  return json({ ok: true });
}

/** GET ?file=<pdf>&mode=view|download: a fresh, short-lived S3 link for one of the signed-in user's documents. */
export async function handleHarnessOpen(request: Request, deps: HarnessDocumentsDeps): Promise<Response> {
  const user = await deps.getUser();
  if (!user) return json({ error: 'Sign in to open your Harness documents.', code: 'session_expired' }, 401);
  if (!deps.s3) return json({ error: 'Document storage is not configured.', code: 's3_unconfigured' }, 503);
  const url = new URL(request.url), file = url.searchParams.get('file') ?? '', mode = url.searchParams.get('mode');
  if (!FILE.test(file) || (mode !== 'view' && mode !== 'download')) return json({ error: 'Choose a document.', code: 'bad_request' }, 400);
  const signed = await presignS3GetUrl(deps.s3, { key: `${await harnessPrefix(user.userId)}/${file}`, filename: file, inline: mode === 'view', expiresInSeconds: 300, nowMs: deps.nowMs });
  return new Response(null, { status: 302, headers: { Location: signed.url, 'Cache-Control': 'no-store' } });
}
