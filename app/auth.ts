import { env } from 'cloudflare:workers';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getGoogleClientId, readGoogleUser } from '../lib/auth/google';
import { resolveIdentity, type AppUser } from '../lib/identity';
import { readPasswordUser } from '../lib/auth/email-password';
import { getAccountConsent } from '../lib/account-consent';
import { resolveCanonicalUserId } from '../lib/account-linking';
export type { AppUser } from '../lib/identity';

export function googleSignInEnabled(): boolean {
  return getGoogleClientId(env) !== null;
}

/** Returns the raw authenticated credential identity without cross-provider email linking. */
export async function getCredentialUser(): Promise<AppUser | null> {
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get('cookie') ?? '';
  return resolveIdentity(cookieHeader, process.env.NODE_ENV === 'development',
    async secure => env.DB ? readGoogleUser(env.DB, cookieHeader, secure) : null,
    async () => null,
    async () => env.DB ? readPasswordUser(env.DB,cookieHeader,process.env.NODE_ENV !== 'development') : null);
}

export async function getAppUser(): Promise<AppUser | null> {
  const raw = await getCredentialUser();
  if (!raw || !env.DB) return raw;
  return resolveCanonicalUserId(env.DB, raw);
}

export async function requireAppUser(): Promise<AppUser> {
  const user = await getAppUser();
  if (!user) redirect('/signin');
  await requireAccountSetup(user);
  return user;
}

/** All sign-in methods converge here before the first personal intake. */
export async function requireAccountSetup(user: AppUser): Promise<void> {
  if (!env.DB) throw new Error('Account storage is unavailable.');
  const consent = await getAccountConsent(env.DB, user.userId);
  // A withdrawal does not lock users out of their existing data or account.
  if (!consent) redirect('/signup/consent');
}
