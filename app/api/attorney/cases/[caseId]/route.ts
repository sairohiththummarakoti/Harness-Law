import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { AttorneyCaseError, getAssignedCaseDetail, saveAttorneyReview } from '@/lib/attorney/cases';
import { authJson, isSameOrigin } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

async function requireAttorney(request: Request, write = false) {
  const user = await getAppUser();
  if (!user) return { error: authJson({ error: 'Sign in to open the attorney portal.' }, 401) };
  if (!matchesExpectedAccount(request, user.userId)) return { error: authJson({ error: 'Session changed. Reload this page.' }, 401) };
  if (write && !isSameOrigin(request)) return { error: authJson({ error: 'Invalid request origin.' }, 403) };
  if (!env.DB) return { error: authJson({ error: 'Attorney storage is unavailable.' }, 503) };
  const access = await getAttorneyAccess(env.DB, user);
  if (!access) return { error: authJson({ error: 'Active attorney access is required.' }, 403) };
  return { access, db: env.DB };
}

export async function GET(request: Request, context: { params: Promise<{ caseId: string }> }) {
  const guard = await requireAttorney(request, false);
  if (guard.error) return guard.error;
  try {
    const { caseId } = await context.params;
    return authJson(await getAssignedCaseDetail(guard.db, guard.access.attorneyId, caseId));
  } catch (err) {
    if (err instanceof AttorneyCaseError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Assigned case could not be loaded.' }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ caseId: string }> }) {
  const guard = await requireAttorney(request, true);
  if (guard.error) return guard.error;
  try {
    const { caseId } = await context.params;
    const body = await request.json() as Record<string, unknown>;
    return authJson(await saveAttorneyReview(guard.db, guard.access.attorneyId, caseId, body));
  } catch (err) {
    if (err instanceof AttorneyCaseError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Could not save attorney review.' }, 500);
  }
}
