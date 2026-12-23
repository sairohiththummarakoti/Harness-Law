/**
 * Direct uploads: the browser sends the file straight to S3, so the portal server (Cloudflare, 128 MB memory,
 * 100 MB request limit) never carries the bytes. That allows files up to 100 MB and several uploads at once.
 *
 *   POST /api/evidence/direct { step: "start", caseId, uploadId, name, size, sha256, folderId }
 *     -> checks name, size, consent and folder, reserves the upload (same reservation as the classic upload),
 *        and returns a presigned PUT whose signed headers pin the SHA-256 (S3 rejects any other bytes)
 *   browser PUT -> S3 (the bucket's users/ notification starts the document pipeline right away)
 *   POST /api/evidence/direct { step: "complete", ... same fields }
 *     -> HEAD: size, SHA-256 (our metadata and S3's checksum) and version must match the reservation;
 *        the first bytes go through the same content checks as classic uploads (text files: all of it);
 *        the version is pinned in the catalog, then the file is attached to the case.
 *
 * Attaching only ADDS a document, so it is applied to the latest case revision (compare-and-swap, retried)
 * instead of failing when another upload of the same batch saved first. That is what makes parallel uploads safe.
 */
import { matchesExpectedAccount } from './account-context.ts';
import type { CaseState, Evidence } from './model.ts';
import { maxUploadBytes, MAX_FILE_BYTES, safeFilename, TEXT_EXTENSIONS, validateUploadedFileBytes, validUploadName } from './validation.ts';
import {
  attachment, caseGuard, cleanDeletedUpload, destination, evidenceObjectLocation, matchesUpload, publicDocument, uploadIdentity,
  type EvidenceObjectRow, type EvidenceStorageDependencies,
} from './evidence-storage.ts';
import { presignEvidencePutUrl, presignS3GetUrl, presignS3HeadUrl } from './storage/s3-presign.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[a-f0-9]{64}$/;
const SNIFF_BYTES = 512 * 1024;
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const error = (message: string, status: number, code: string) => json({ error: message, code }, status);

type Body = { step?: unknown; caseId?: unknown; uploadId?: unknown; name?: unknown; size?: unknown; sha256?: unknown; folderId?: unknown };
type Parsed = { step: 'start' | 'complete'; caseId: string; uploadId: string; name: string; size: number; sha256: string; folderId: string | null };

function parse(body: Body): Parsed | string {
  const step = body.step === 'start' || body.step === 'complete' ? body.step : null;
  const caseId = typeof body.caseId === 'string' ? body.caseId : '';
  const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
  const name = safeFilename(typeof body.name === 'string' ? body.name : '');
  const size = typeof body.size === 'number' ? body.size : 0;
  const sha256 = typeof body.sha256 === 'string' ? body.sha256.toLowerCase() : '';
  const folderId = body.folderId === null || body.folderId === undefined || body.folderId === '' ? null : body.folderId;
  if (!step || !caseId || caseId.length > 150 || !UUID.test(uploadId) || !HEX64.test(sha256)
      || (folderId !== null && (typeof folderId !== 'string' || folderId.length > 150))) return 'Reload your case and choose the file again.';
  if (!validUploadName(name)) return 'Supported files: PDF, DOCX, TXT, Markdown, CSV, JSON, JPG, and PNG.';
  if (!Number.isSafeInteger(size) || size < 1) return 'The document is empty. Choose a file containing evidence.';
  if (size > maxUploadBytes(name)) return `Each document must be ${maxUploadBytes(name) / 1024 / 1024} MB or smaller.`;
  return { step, caseId, uploadId, name, size, sha256, folderId: folderId as string | null };
}

function newDocument(id: string, name: string, size: number, folderId: string | null, uploadedAt: string): Evidence {
  return {
    id, objectId: id, name, version: 1, status: 'needs_attention', language: 'Not extracted', pages: 0, bytes: size,
    kind: name.split('.').pop()!.toUpperCase(), excerpt: '', associations: [], exhibit: '', uploadedAt, sample: false,
    issue: 'Stored in quarantine. Safety scanning and text extraction are not connected yet; preview and criterion processing are unavailable.',
    previousVersions: [], folderId,
  };
}

export async function handleDirectUpload(request: Request, deps: EvidenceStorageDependencies): Promise<Response> {
  try {
    const user = await deps.getUser();
    if (!user) return error('Sign in to upload evidence.', 401, 'session_expired');
    if (!matchesExpectedAccount(request, user.userId)) return error('Your session changed. Sign in to the account used in this tab before continuing.', 401, 'session_changed');
    if (request.headers.get('origin') !== new URL(request.url).origin) return error('This request did not originate from this app.', 403, 'invalid_origin');
    if (!deps.direct || deps.store?.uploadBackend !== 's3') return error('Direct uploads are not available.', 503, 'direct_unavailable');
    let body: Body;
    try { body = await request.json() as Body; } catch { return error('Reload your case and choose the file again.', 400, 'invalid_upload'); }
    const req = parse(body);
    if (typeof req === 'string') return error(req, req.includes('MB') ? 413 : 400, 'invalid_upload');
    return req.step === 'start' ? await start(req, user.userId, deps) : await complete(req, user.userId, deps);
  } catch (err) {
    console.error('[evidence-direct-upload-error]', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    return error('The upload could not be completed. Retry the same file.', 503, 'upload_failed');
  }
}

async function start(req: Parsed, userId: string, deps: EvidenceStorageDependencies): Promise<Response> {
  const direct = deps.direct!;
  let state = await deps.repository.readCase(userId);
  const guard = caseGuard(state, req.caseId);
  if (guard || !state) return guard!;
  if (!state.consent) return error('Uploads are paused. Enable uploads in Workspace settings.', 403, 'consent_required');
  const identity = await uploadIdentity(userId, req.caseId, req.uploadId);
  let row = await deps.repository.readObject(userId, req.caseId, identity.id);
  if (row?.deletedAt) { await cleanDeletedUpload(row, deps); return error('This upload was deleted. Select the file again to create a new upload.', 410, 'file_deleted'); }
  if (row && !matchesUpload(row, req.name, req.size, req.sha256, null)) return error('This upload attempt belongs to a different file. Choose the file again.', 409, 'upload_id_conflict');
  if (row && state.documents.some(d => !d.sample && d.objectId === row!.id)) return json({ attached: true });
  for (let attempt = 0; !row && attempt < 6; attempt++) {
    const target = destination(state, true, req.folderId, null);
    if (target.error) return target.error;
    const document = newDocument(identity.id, req.name, req.size, target.folderId, new Date(direct.nowMs ?? Date.now()).toISOString());
    const prepared = attachment(state, document, null);
    if (prepared.error) return prepared.error;
    const objectKey = await evidenceObjectLocation(state, identity.owner, identity.id, target.folderId, req.name, 's3');
    // The reservation is tied to a case revision; another upload saving first just means: try the new revision.
    row = await deps.repository.registerObject({ id: identity.id, ownerId: userId, caseId: req.caseId, objectKey,
      metadata: { ...document, contentHash: req.sha256, uploadReplacementSourceId: null, uploadOriginalName: req.name, storageBackend: 's3' },
      createdAt: document.uploadedAt }, state.revision);
    if (!row) {
      state = await deps.repository.readCase(userId);
      const again = caseGuard(state, req.caseId);
      if (again || !state) return again!;
    }
  }
  if (!row) return error('Your case is busy saving other changes. Retry this file.', 409, 'revision_conflict');
  if (row.deletedAt) { await cleanDeletedUpload(row, deps); return error('This upload was deleted.', 410, 'file_deleted'); }
  if (!matchesUpload(row, req.name, req.size, req.sha256, null) || !row.objectKey.startsWith('s3:')) return error('This upload attempt belongs to a different file. Choose the file again.', 409, 'upload_id_conflict');
  if (row.metadata.storageVersion) return json({ uploaded: true });          // a retry after the bytes arrived
  // HARNESS_S3_ACCELERATE=true (and Transfer Acceleration on the bucket): the browser uploads to the nearest AWS edge
  const put = await presignEvidencePutUrl(direct.accelerate ? { ...direct.s3, accelerate: true } : direct.s3, { key: row.objectKey.slice(3), sha256Hex: req.sha256, expiresInSeconds: 900, nowMs: direct.nowMs });
  return json({ uploadUrl: put.url, headers: put.headers, expiresInSeconds: put.expiresInSeconds });
}

async function verifyStored(row: EvidenceObjectRow, req: Parsed, deps: EvidenceStorageDependencies): Promise<{ version: string } | Response> {
  const direct = deps.direct!, doFetch = direct.fetch ?? fetch, key = row.objectKey.slice(3);
  const head = await presignS3HeadUrl(direct.s3, { key, nowMs: direct.nowMs });
  const res = await doFetch(head.url, { method: 'HEAD' });
  if (res.status === 404) return error('The file has not reached storage yet. Retry this file.', 409, 'upload_missing');
  if (!res.ok) {
    console.error('[evidence-direct-upload] HEAD', res.status, res.headers.get('x-amz-request-id'));
    return error(`Storage could not confirm the file (S3 ${res.status}). Retry this file.`, 503, 'upload_failed');
  }
  const version = res.headers.get('x-amz-version-id') || '';
  if (Number(res.headers.get('content-length')) !== req.size || res.headers.get('x-amz-meta-sha256') !== req.sha256 || !version || version === 'null')
    return error('The stored file did not match the upload. Choose the file again.', 422, 'integrity_failure');
  // Same content checks as classic uploads: text formats are read whole (they are at most 20 MB).
  const ext = req.name.split('.').pop()?.toLowerCase() || '';
  const whole = TEXT_EXTENSIONS.includes(ext);
  const get = await presignS3GetUrl(direct.s3, { key, expiresInSeconds: 60, nowMs: direct.nowMs });
  const bytesRes = await doFetch(get.url, whole ? {} : { headers: { Range: `bytes=0-${Math.min(req.size, SNIFF_BYTES) - 1}` } });
  if (!bytesRes.ok) {
    console.error('[evidence-direct-upload] GET', bytesRes.status, bytesRes.headers.get('x-amz-request-id'));
    return error(`Storage could not confirm the file (S3 read ${bytesRes.status}). Retry this file.`, 503, 'upload_failed');
  }
  const readVersion = bytesRes.headers.get('x-amz-version-id');
  if (readVersion && readVersion !== version) return error('The stored file changed during the upload. Choose the file again.', 409, 'integrity_failure');
  const bytes = new Uint8Array(await bytesRes.arrayBuffer());
  if (whole && bytes.length > MAX_FILE_BYTES) return error('Text documents must be 20 MB or smaller.', 413, 'file_too_large');
  const issue = validateUploadedFileBytes(bytes, req.name);
  if (issue) return error(issue, 422, 'unsupported_content');
  return { version };
}

async function complete(req: Parsed, userId: string, deps: EvidenceStorageDependencies): Promise<Response> {
  const identity = await uploadIdentity(userId, req.caseId, req.uploadId);
  let row = await deps.repository.readObject(userId, req.caseId, identity.id);
  if (!row) return error('Start the upload again.', 409, 'upload_missing');
  if (row.deletedAt) { await cleanDeletedUpload(row, deps); return error('This upload was deleted.', 410, 'file_deleted'); }
  if (!matchesUpload(row, req.name, req.size, req.sha256, null) || !row.objectKey.startsWith('s3:')) return error('This upload attempt belongs to a different file. Choose the file again.', 409, 'upload_id_conflict');
  if (!row.metadata.storageVersion) {
    const checked = await verifyStored(row, req, deps);
    if (checked instanceof Response) return checked;
    await deps.direct!.catalog.pinS3Version(row, checked.version, req.sha256);
    row = await deps.repository.readObject(userId, req.caseId, identity.id);
    if (!row || row.deletedAt) { if (row) await cleanDeletedUpload(row, deps); return error('This upload was deleted.', 410, 'file_deleted'); }
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    const state: CaseState | null = await deps.repository.readCase(userId);
    const guard = caseGuard(state, req.caseId);
    if (guard || !state) return guard!;
    const attached = state.documents.find(d => !d.sample && d.objectId === row!.id);
    if (attached) return json({ document: { ...publicDocument(row), folderId: attached.folderId ?? null }, state, revision: state.revision });
    if (!state.consent) return error('Processing consent was withdrawn. The file was not attached.', 403, 'consent_required');
    const target = destination(state, true, req.folderId, null);
    if (target.error) return target.error;
    const document = { ...publicDocument(row), folderId: target.folderId };
    const final = attachment(state, document, null);
    if (final.error || !final.state) return final.error!;
    if (await deps.repository.saveCase(userId, req.caseId, state.revision, final.state))
      return json({ document, state: final.state, revision: final.state.revision }, 201);
    await new Promise(resolve => setTimeout(resolve, 40 + attempt * 60 + Math.floor(Math.random() * 60)));   // another save won: retry on top of it
  }
  return error('Your case is busy saving other changes. Retry this file.', 409, 'revision_conflict');
}
