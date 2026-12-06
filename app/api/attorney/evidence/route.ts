import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { AttorneyCaseError, readAssignedCaseEvidence } from '@/lib/attorney/cases';
import { createConfiguredEvidenceBlobStore } from '@/lib/evidence-blob-store';
import { createEvidenceObjectCatalog } from '@/lib/evidence-d1';
import { attachmentDisposition } from '@/lib/evidence-storage';
import { authJson } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getAppUser();
  if (!user) return authJson({ error: 'Sign in to view evidence.' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return authJson({ error: 'Session changed. Reload this page.' }, 401);
  if (!env.DB) return authJson({ error: 'Storage is unavailable.' }, 503);
  const access = await getAttorneyAccess(env.DB, user);
  if (!access) return authJson({ error: 'Active attorney access is required.' }, 403);

  const url = new URL(request.url);
  const caseId = url.searchParams.get('caseId')?.trim() ?? '';
  const objectId = url.searchParams.get('objectId')?.trim() ?? '';
  const inline = url.searchParams.get('inline') === '1';
  if (!caseId || !objectId) return authJson({ error: 'caseId and objectId are required.' }, 400);

  try {
    const bindings: Record<string, unknown> = {
      ...(typeof process !== 'undefined' && process.env ? process.env : {}),
      ...(env as unknown as Record<string, unknown>),
    };
    const store = createConfiguredEvidenceBlobStore(bindings, createEvidenceObjectCatalog(env.DB));
    const { doc, body, size } = await readAssignedCaseEvidence(env.DB, store, access.attorneyId, caseId, objectId);
    const ext = doc.name.split('.').pop()?.toLowerCase() ?? '';
    const inlineMime = ext === 'pdf' ? 'application/pdf'
      : ext === 'png' ? 'image/png'
      : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
      : ext === 'txt' || ext === 'md' || ext === 'csv' ? 'text/plain; charset=utf-8'
      : ext === 'json' ? 'application/json; charset=utf-8'
      : 'application/octet-stream';
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': inline ? inlineMime : 'application/octet-stream',
        'Content-Length': String(size),
        'Content-Disposition': inline ? 'inline' : attachmentDisposition(doc.name),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof AttorneyCaseError) return authJson({ error: err.message, code: err.code }, err.status);
    console.error('Attorney evidence read error:', err);
    const detail = err instanceof Error && err.message ? err.message : 'Could not read evidence file.';
    return authJson({ error: detail, code: 'evidence_read_failed' }, 503);
  }
}
