/**
 * Harness documents: PDFs generated for an applicant from their own evidence (for example the
 * authorship section of an EB-1A petition), written by the document pipeline to
 *   users/<sha256(userId)>/harness-documents/index.json   (list, newest first)
 *   users/<sha256(userId)>/harness-documents/<file>.pdf
 * The key prefix is computed on the server from the signed-in user only, so a user can never
 * reach another user's documents. The listing returns short-lived presigned links.
 */
import type { S3Config } from './integrations/provider-contracts.ts';
import { sha256Hex } from './evidence-ask.ts';
import { presignS3GetUrl } from './storage/s3-presign.ts';

export type HarnessDocument = {
  file: string; title: string; criterion: string; createdAt: string; papers: number; pages: number;
  viewUrl: string; downloadUrl: string;
};
export type HarnessDocumentsDeps = {
  getUser(): Promise<{ userId: string } | null>;
  s3: S3Config | null;
  fetch?: typeof fetch;
  nowMs?: number;
};

const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.pdf$/;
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
  for (const raw of Array.isArray(entries) ? entries.slice(0, 50) : []) {
    const e = raw as Record<string, unknown>;
    const file = typeof e.file === 'string' ? e.file : '';
    if (!FILE.test(file)) continue;                       // never sign anything but a plain PDF name
    const key = `${prefix}/${file}`;
    const title = typeof e.title === 'string' ? e.title.slice(0, 200) : file;
    const [view, download] = await Promise.all([
      presignS3GetUrl(deps.s3, { key, filename: file, inline: true, expiresInSeconds: 600, nowMs: deps.nowMs }),
      presignS3GetUrl(deps.s3, { key, filename: file, expiresInSeconds: 600, nowMs: deps.nowMs }),
    ]);
    documents.push({
      file, title, criterion: typeof e.criterion === 'string' ? e.criterion.slice(0, 120) : '',
      createdAt: typeof e.createdAt === 'string' ? e.createdAt : '',
      papers: Number.isFinite(e.papers) ? Number(e.papers) : 0, pages: Number.isFinite(e.pages) ? Number(e.pages) : 0,
      viewUrl: view.url, downloadUrl: download.url,
    });
  }
  return json({ documents });
}
