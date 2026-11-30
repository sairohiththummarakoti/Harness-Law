import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { matchesExpectedAccount } from '@/lib/account-context';
import { database, json, parseCase, readCase, sameOrigin } from '@/lib/api';
import { loadIntegrationConfig } from '@/lib/integrations/config';
import { buildEvidenceObjectKey, presignS3GetUrl, presignS3PutUrl } from '@/lib/storage/s3-presign';
import { MAX_FILE_BYTES, safeFilename, validUploadName } from '@/lib/validation';

export const dynamic = 'force-dynamic';

function resolveS3Config() {
  const runtimeEnv = env as unknown as Record<string, unknown>;
  const procEnv = typeof process !== 'undefined' ? (process.env as Record<string, unknown>) : {};
  const settings = {
    HARNESS_S3_BUCKET: runtimeEnv.HARNESS_S3_BUCKET ?? procEnv.HARNESS_S3_BUCKET,
    HARNESS_S3_REGION: runtimeEnv.HARNESS_S3_REGION ?? procEnv.HARNESS_S3_REGION,
    HARNESS_S3_ACCESS_KEY_ID: runtimeEnv.HARNESS_S3_ACCESS_KEY_ID ?? procEnv.HARNESS_S3_ACCESS_KEY_ID,
    HARNESS_S3_SECRET_ACCESS_KEY: runtimeEnv.HARNESS_S3_SECRET_ACCESS_KEY ?? procEnv.HARNESS_S3_SECRET_ACCESS_KEY,
    HARNESS_S3_SESSION_TOKEN: runtimeEnv.HARNESS_S3_SESSION_TOKEN ?? procEnv.HARNESS_S3_SESSION_TOKEN,
  };
  return loadIntegrationConfig(settings).s3 ?? null;
}

export async function POST(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in to upload evidence.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return json({ error: 'Session mismatch.', code: 'session_changed' }, 401);
  if (!sameOrigin(request)) return json({ error: 'Invalid request origin.' }, 403);

  const s3 = resolveS3Config();
  if (!s3) return json({ error: 'AWS S3 evidence storage is not configured.', code: 's3_unconfigured' }, 503);

  try {
    const body = await request.json() as { filename?: string; contentType?: string; size?: number; version?: number };
    const filename = safeFilename(typeof body.filename === 'string' ? body.filename : '');
    const contentType = typeof body.contentType === 'string' && body.contentType.trim() ? body.contentType.trim() : 'application/octet-stream';
    const size = typeof body.size === 'number' ? body.size : 0;
    const version = typeof body.version === 'number' && Number.isInteger(body.version) && body.version > 0 ? body.version : 1;

    if (!validUploadName(filename)) return json({ error: 'Supported files: PDF, DOCX, TXT, JPG, and PNG.' }, 415);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) {
      return json({ error: 'Each document must be between 1 byte and 20 MB.' }, 413);
    }

    const row = await readCase(user.userId);
    if (!row) return json({ error: 'Create and save a case before uploading.' }, 409);
    const state = parseCase(row);
    if (!state.consent) return json({ error: 'Save your processing consent before uploading documents.', code: 'consent_required' }, 403);

    const evidenceId = `upload-${crypto.randomUUID()}`;
    const rawKey = buildEvidenceObjectKey({ caseId: state.id, evidenceId, versionId: version, kind: 'original' });
    const presigned = await presignS3PutUrl(s3, { key: rawKey, contentType, expiresInSeconds: 300 });

    return json({
      evidenceId,
      caseId: state.id,
      objectKey: `s3:${rawKey}`,
      rawKey,
      bucket: s3.bucket,
      uploadUrl: presigned.url,
      headers: presigned.headers,
      expiresInSeconds: presigned.expiresInSeconds,
    });
  } catch {
    return json({ error: 'Could not issue presigned upload URL.' }, 400);
  }
}

export async function GET(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in to download evidence.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return json({ error: 'Session mismatch.', code: 'session_changed' }, 401);

  const s3 = resolveS3Config();
  if (!s3) return json({ error: 'AWS S3 evidence storage is not configured.', code: 's3_unconfigured' }, 503);

  const objectId = new URL(request.url).searchParams.get('objectId')?.trim();
  if (!objectId) return json({ error: 'objectId is required.' }, 400);

  const obj = await database()
    .prepare('SELECT id, object_key, metadata_json, deleted_at FROM evidence_objects WHERE id = ? AND owner_id = ?')
    .bind(objectId, user.userId)
    .first<{ id: string; object_key: string; metadata_json: string; deleted_at: string | null }>();

  if (!obj || obj.deleted_at) return json({ error: 'Evidence object not found.' }, 404);
  if (!obj.object_key.startsWith('s3:')) {
    return json({ error: 'Object is not yet stored in S3. Use /api/evidence for legacy R2 download.', code: 'legacy_r2_object' }, 409);
  }

  const meta = JSON.parse(obj.metadata_json) as { name?: string; s3Version?: string };
  const rawKey = obj.object_key.slice(3);
  const presigned = await presignS3GetUrl(s3, {
    key: rawKey,
    versionId: meta.s3Version,
    filename: meta.name || 'evidence',
    expiresInSeconds: 300,
  });

  return json({
    objectId: obj.id,
    downloadUrl: presigned.url,
    expiresInSeconds: presigned.expiresInSeconds,
    versionId: meta.s3Version ?? null,
  });
}
