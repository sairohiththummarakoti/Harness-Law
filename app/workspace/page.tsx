import type { Metadata } from 'next';
import { getAppUser, requireAccountSetup } from '../auth';
import Workspace from '../workspace';
import { normalizeWorkspacePage } from '@/lib/workspace-navigation';
import { env } from 'cloudflare:workers';
import { getAdminAccess } from '@/lib/admin/access';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { redirect } from 'next/navigation';
import { getAccountFlow, type AccountFlow } from '@/lib/intake-entry';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your workspace · Harness Law' };

export default async function WorkspacePage({ searchParams }: { searchParams: Promise<{ sample?: string; view?: string }> }) {
  const [user, params] = await Promise.all([getAppUser(), searchParams]);
  const accountView = params.view === 'account';
  if (accountView && !user && params.sample !== '1') redirect('/signin');
  if (user && params.sample !== '1' && !accountView) await requireAccountSetup(user);
  let accountFlow: AccountFlow = 'workspace';
  let flowUnavailable = false;
  if (user && params.sample !== '1') {
    try {
      if (!env.DB) throw new Error('Account storage is unavailable.');
      accountFlow = await getAccountFlow(env.DB, user.userId);
    } catch { flowUnavailable = true; }
  }
  if (flowUnavailable && !accountView) return <main className="panel" style={{ margin: '48px auto', maxWidth: 640, padding: 32 }}><h1>We couldn’t open your workspace.</h1><p>Your saved information is unchanged. Please try again.</p><a className="button primary" href="/workspace">Try again</a></main>;
  if (!accountView && accountFlow === 'intake') redirect('/onboarding');
  if (!accountView && accountFlow === 'evidence') redirect('/evidence-setup');
  const accountExitHref = flowUnavailable ? '/workspace' : accountFlow === 'intake' ? '/onboarding' : accountFlow === 'evidence' ? '/evidence-setup' : undefined;
  let canAccessAdmin = false;
  let canAccessAttorney = false;
  try {
    const runtime = env as unknown as { DB?: D1Database; HARNESS_ADMIN_OWNER_EMAIL?: string };
    canAccessAdmin = !!(user && runtime.DB && await getAdminAccess(runtime.DB, user, runtime.HARNESS_ADMIN_OWNER_EMAIL));
    canAccessAttorney = !!(user && runtime.DB && await getAttorneyAccess(runtime.DB, user));
  } catch { /* Admin/attorney availability must not prevent access to a personal workspace. */ }
  return <Workspace user={user ? { userId: user.userId, displayName: user.displayName, email: user.email, provider: user.provider } : null} forceSample={params.sample === '1'} canAccessAdmin={canAccessAdmin} canAccessAttorney={canAccessAttorney} showOverview={params.view === 'overview'} initialPage={params.view ? normalizeWorkspacePage(params.view) : undefined} accountExitHref={accountExitHref} />;
}
