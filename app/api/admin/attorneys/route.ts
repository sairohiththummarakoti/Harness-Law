import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAdminAccess } from '@/lib/admin/access';
import { AdminOperationError, listAdminAttorneys, setAttorneyStatus } from '@/lib/admin/attorneys';
import { AttorneyInviteError, inviteAttorney } from '@/lib/attorney/invites';
import { authJson, isSameOrigin } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';
import type { PasswordAuthEnv } from '@/lib/auth/email-password';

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
    return authJson({ attorneys: await listAdminAttorneys(guard.db) });
  } catch {
    return authJson({ error: 'Attorneys could not be loaded.' }, 503);
  }
}

export async function POST(request: Request) {
  const guard = await requireAdmin(request, true);
  if (guard.error) return guard.error;
  try {
    const body = await request.json() as { name?: unknown; email?: unknown };
    const result = await inviteAttorney(guard.db, env as unknown as PasswordAuthEnv, request.url, guard.access, body);
    return authJson({ ok: true, ...result, attorneys: await listAdminAttorneys(guard.db) }, 201);
  } catch (err) {
    if (err instanceof AttorneyInviteError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Could not invite attorney.' }, 500);
  }
}

export async function PATCH(request: Request) {
  const guard = await requireAdmin(request, true);
  if (guard.error) return guard.error;
  try {
    const body = await request.json() as { attorneyId?: unknown; action?: unknown };
    const attorneyId = typeof body.attorneyId === 'string' ? body.attorneyId.trim() : '';
    if (!attorneyId) return authJson({ error: 'Choose an attorney.' }, 400);
    if (body.action === 'resend') {
      const row = await guard.db.prepare('SELECT name, email FROM attorneys WHERE id = ?').bind(attorneyId).first<{ name: string; email: string }>();
      if (!row) return authJson({ error: 'Attorney not found.' }, 404);
      const result = await inviteAttorney(guard.db, env as unknown as PasswordAuthEnv, request.url, guard.access, row);
      return authJson({ ok: true, ...result, attorneys: await listAdminAttorneys(guard.db) });
    }
    if (body.action === 'suspend' || body.action === 'reactivate') {
      await setAttorneyStatus(guard.db, guard.access, attorneyId, body.action === 'suspend' ? 'suspended' : 'active');
      return authJson({ ok: true, attorneys: await listAdminAttorneys(guard.db) });
    }
    return authJson({ error: 'Unsupported action.' }, 400);
  } catch (err) {
    if (err instanceof AdminOperationError || err instanceof AttorneyInviteError) {
      return authJson({ error: err.message, code: err.code }, err.status);
    }
    return authJson({ error: 'Could not update attorney.' }, 500);
  }
}
