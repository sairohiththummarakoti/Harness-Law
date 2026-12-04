import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAdminAccess } from '@/lib/admin/access';
import {
  AdminOperationError,
  assignCaseToAttorney,
  listAdminAttorneys,
  listAdminUserCaseSummaries,
  unassignCaseFromAttorney,
} from '@/lib/admin/attorneys';
import { authJson, isSameOrigin } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

async function requireAdmin(request: Request, write = false) {
  const user = await getAppUser();
  if (!user) return { error: authJson({ error: 'Sign in to open administration.' }, 401) };
  if (!matchesExpectedAccount(request, user.userId)) return { error: authJson({ error: 'Your signed-in account changed. Reload this page.' }, 401) };
  if (write && !isSameOrigin(request)) return { error: authJson({ error: 'Invalid request origin.' }, 403) };
  if (!env.DB) return { error: authJson({ error: 'Administration is temporarily unavailable.' }, 503) };
  const ownerEmail = (env as unknown as { HARNESS_ADMIN_OWNER_EMAIL?: string }).HARNESS_ADMIN_OWNER_EMAIL;
  const access = await getAdminAccess(env.DB, user, ownerEmail);
  if (!access) return { error: authJson({ error: 'Administrator access is required.' }, 403) };
  return { access, db: env.DB };
}

export async function GET(request: Request) {
  const guard = await requireAdmin(request, false);
  if (guard.error) return guard.error;
  try {
    const search = new URL(request.url).searchParams.get('search') ?? '';
    const [users, attorneys] = await Promise.all([
      listAdminUserCaseSummaries(guard.db, search),
      listAdminAttorneys(guard.db),
    ]);
    return authJson({ users, attorneys });
  } catch {
    return authJson({ error: 'User case summaries could not be loaded.' }, 503);
  }
}

export async function POST(request: Request) {
  const guard = await requireAdmin(request, true);
  if (guard.error) return guard.error;
  try {
    const body = await request.json() as { ownerId?: unknown; caseId?: unknown; attorneyId?: unknown; adminNote?: unknown };
    await assignCaseToAttorney(guard.db, guard.access, body);
    return authJson({ ok: true, users: await listAdminUserCaseSummaries(guard.db), attorneys: await listAdminAttorneys(guard.db) });
  } catch (err) {
    if (err instanceof AdminOperationError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Could not assign case.' }, 500);
  }
}

export async function DELETE(request: Request) {
  const guard = await requireAdmin(request, true);
  if (guard.error) return guard.error;
  try {
    const url = new URL(request.url);
    const caseId = url.searchParams.get('caseId') ?? '';
    const ownerId = url.searchParams.get('ownerId') ?? '';
    await unassignCaseFromAttorney(guard.db, guard.access, caseId, ownerId);
    return authJson({ ok: true, users: await listAdminUserCaseSummaries(guard.db), attorneys: await listAdminAttorneys(guard.db) });
  } catch (err) {
    if (err instanceof AdminOperationError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Could not unassign case.' }, 500);
  }
}
