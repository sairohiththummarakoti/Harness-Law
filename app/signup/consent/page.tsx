import { env } from 'cloudflare:workers';
import { redirect } from 'next/navigation';
import { getAppUser } from '@/app/auth';
import AuthEntry from '@/app/auth-entry';
import { getAccountConsent } from '@/lib/account-consent';
import ConsentForm from './consent-form';

export const dynamic = 'force-dynamic';

export default async function SignupConsentPage({ searchParams }: { searchParams: Promise<{ manage?: string }> }) {
  const [user, params] = await Promise.all([getAppUser(), searchParams]);
  if (!user) redirect('/signup');
  if (params.manage === '1') redirect('/workspace?view=settings');
  if (!env.DB) throw new Error('Account storage is unavailable.');
  const consent = await getAccountConsent(env.DB, user.userId);
  if (consent) redirect('/onboarding');
  return <AuthEntry user={user} completionTitle="Complete your signup"
    completion={<ConsentForm accountId={user.userId} email={user.email} />} />;
}
