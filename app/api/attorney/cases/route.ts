import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { listAssignedCases } from '@/lib/attorney/cases';
import { authJson } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getAppUser();
  if (!user) return authJson({ error: 'Sign in to open the attorney portal.' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return authJson({ error: 'Session changed. Reload this page.' }, 401);
  if (!env.DB) return authJson({ error: 'Attorney storage is unavailable.' }, 503);
  const access = await getAttorneyAccess(env.DB, user);
  if (!access) return authJson({ error: 'Active attorney access is required.' }, 403);
  try {
    const cases = await listAssignedCases(env.DB, access.attorneyId);
    return authJson({ attorney: access, cases });
  } catch {
    return authJson({ error: 'Assigned cases could not be loaded.' }, 503);
  }
}
