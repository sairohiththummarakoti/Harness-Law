import type { CaseState, Evidence } from './model';
import type { EvidenceDeleteTarget } from './evidence-deletion';

export class EvidenceRequestError extends Error {
  constructor(message: string, public status: number, public state?: CaseState, public revision?: number) { super(message); }
}

const deletionIds = new Map<string, string>();
export async function deleteEvidenceItem(target: EvidenceDeleteTarget, accountId: string, state: CaseState, deletionId?: string): Promise<{ state: CaseState; revision: number; deletedFiles: number; deletedFolders: number; cleanupPending: boolean }> {
  const scope = JSON.stringify([accountId, state.id, target.kind, target.id]);
  const requestId = deletionId ?? deletionIds.get(scope) ?? crypto.randomUUID();
  deletionIds.set(scope, requestId);
  const response = await fetch('/api/evidence', {
    method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Harness-Account': accountId },
    body: JSON.stringify({ caseId: state.id, expectedRevision: state.revision, target, deletionId: requestId }), signal: AbortSignal.timeout(90000),
  });
  let data: { error?: string; state?: CaseState; revision?: number; deletedFiles?: number; deletedFolders?: number; cleanupPending?: boolean } = {};
  try { data = await response.json(); } catch { /* Preserve the original HTTP status. */ }
  if (!response.ok || !data.state || data.revision === undefined) throw new EvidenceRequestError(data.error || (response.status === 401 ? 'Your session changed or expired. Sign in to the same account again.' : 'Deletion could not be completed. Retry to check its status.'), response.status, data.state, data.revision);
  return { state: data.state, revision: data.revision, deletedFiles: data.deletedFiles ?? 0, deletedFolders: data.deletedFolders ?? 0, cleanupPending: data.cleanupPending === true };
}

const uploadIds = new WeakMap<File, Map<string, string>>();
export function uploadIdentity(file: File, scope: string): string {
  let identities = uploadIds.get(file);
  if (!identities) { identities = new Map(); uploadIds.set(file, identities); }
  let id = identities.get(scope);
  if (!id) { id = crypto.randomUUID(); identities.set(scope, id); }
  return id;
}

/** The server retains and attaches the file before this promise succeeds. */
export async function uploadEvidenceFile(file: File, accountId: string, state: CaseState, folderId: string | null = null, replacementSourceId: string | null = null): Promise<{ document: Evidence; state: CaseState; revision: number; replayed: boolean }> {
  const body = new FormData();
  body.append('file', file);
  body.append('caseId', state.id);
  body.append('expectedRevision', String(state.revision));
  body.append('uploadId', uploadIdentity(file, `${accountId}:${state.id}:${folderId ?? ''}:${replacementSourceId ?? ''}`));
  if (folderId) body.append('folderId', folderId);
  if (replacementSourceId) body.append('replacementSourceId', replacementSourceId);
  // Canceling local parsing cannot undo a storage commit. Always settle retention.
  const response = await fetch('/api/evidence', { method: 'POST', body, credentials: 'same-origin', headers: { 'X-Harness-Account': accountId }, signal: AbortSignal.timeout(90000) });
  let data: { error?: string; document?: Evidence; state?: CaseState; revision?: number } = {};
  try { data = await response.json(); } catch { /* Preserve auth/HTTP status. */ }
  if (!response.ok || !data.document || !data.state || data.revision === undefined) {
    throw new EvidenceRequestError(data.error || (response.status === 401 ? 'Your session changed or expired. Sign in to the same account again.' : 'The file could not be saved. Retry the same file to check its upload.'), response.status, data.state, data.revision);
  }
  return { document: data.document, state: data.state, revision: data.revision, replayed: response.status === 200 };
}

export class DirectUploadUnavailable extends Error {}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function putWithProgress(url: string, headers: Record<string, string>, file: File, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(event.loaded / event.total); };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 || xhr.status === 412 ? resolve() : reject(new Error(`Storage refused the upload (${xhr.status}).`));
    xhr.onerror = () => reject(new Error('The upload was interrupted. Retry the same file.'));
    xhr.timeout = 30 * 60 * 1000;
    xhr.ontimeout = () => reject(new Error('The upload took too long. Retry the same file.'));
    xhr.send(file);
  });
}

/** Browser -> S3 directly (up to 100 MB), then the portal verifies and attaches it (lib/evidence-direct-upload.ts).
 * Throws DirectUploadUnavailable when the portal has no direct uploads, so the caller can use uploadEvidenceFile. */
export async function uploadEvidenceFileDirect(file: File, accountId: string, caseId: string, folderId: string | null, onProgress?: (fraction: number) => void): Promise<{ document: Evidence; state: CaseState; revision: number }> {
  const sha256 = await sha256Hex(file);
  const fields = { caseId, uploadId: uploadIdentity(file, `${accountId}:${caseId}:${folderId ?? ''}:direct`), name: file.name, size: file.size, sha256, folderId };
  const call = async (step: 'start' | 'complete') => {
    const response = await fetch('/api/evidence/direct', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Harness-Account': accountId }, body: JSON.stringify({ step, ...fields }), signal: AbortSignal.timeout(90000) });
    let data: { error?: string; code?: string; uploadUrl?: string; headers?: Record<string, string>; uploaded?: boolean; attached?: boolean; document?: Evidence; state?: CaseState; revision?: number } = {};
    try { data = await response.json(); } catch { /* keep the HTTP status */ }
    if (response.status === 503 && data.code === 'direct_unavailable') throw new DirectUploadUnavailable(data.error);
    if (!response.ok) throw new EvidenceRequestError(data.error || (response.status === 401 ? 'Your session changed or expired. Sign in to the same account again.' : 'The file could not be saved. Retry the same file.'), response.status, data.state, data.revision);
    return data;
  };
  const started = await call('start');
  if (!started.uploaded && !started.attached && started.uploadUrl) await putWithProgress(started.uploadUrl, started.headers ?? {}, file, onProgress);
  onProgress?.(1);
  let done = await call('complete');
  for (let attempt = 0; attempt < 3 && !done.document; attempt++) done = await call('complete');   // eventual HEAD after PUT
  if (!done.document || !done.state || done.revision === undefined) throw new EvidenceRequestError('The file is stored, but could not be attached. Retry the same file.', 409);
  return { document: done.document, state: done.state, revision: done.revision };
}

export async function readEvidenceFile(document: Evidence, accountId: string | null, caseId: string, signal?: AbortSignal): Promise<File> {
  if (signal?.aborted) throw new DOMException('Canceled', 'AbortError');
  if (document.sample) return new File([document.excerpt], document.name.replace(/\.[^.]+$/, '') + '.txt', { type: 'text/plain' });
  if (!accountId || !document.objectId) throw new Error('Sign in to your personal case to use this file.');
  const query = new URLSearchParams({ caseId, objectId: document.objectId });
  const response = await fetch(`/api/evidence?${query}`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Harness-Account': accountId }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
  if (!response.ok) {
    let message = response.status === 401 ? 'Your session changed or expired. Sign in to the same account again.' : 'This file could not be opened. Refresh your case and try again.';
    try { const data = await response.json() as { error?: unknown }; if (typeof data.error === 'string') message = data.error; } catch { /* Preserve safe fallback. */ }
    throw new EvidenceRequestError(message, response.status);
  }
  const blob = await response.blob();
  if (blob.size > 100 * 1024 * 1024 || blob.size !== document.bytes) throw new Error('The saved file size did not match its record. Please try again.');
  return new File([blob], document.name, { type: 'application/octet-stream' });
}

export async function renameEvidenceItem(objectId: string, name: string, accountId: string, state: CaseState): Promise<{ state: CaseState; revision: number }> {
  const response = await fetch('/api/evidence', {
    method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Harness-Account': accountId },
    body: JSON.stringify({ caseId: state.id, expectedRevision: state.revision, objectId, name }), signal: AbortSignal.timeout(30000),
  });
  const data = await response.json() as { state?: CaseState; revision?: number; error?: string };
  if (!response.ok || !data.state || data.revision === undefined) throw new EvidenceRequestError(data.error || 'The name could not be saved.', response.status, data.state, data.revision);
  return { state: data.state, revision: data.revision };
}
