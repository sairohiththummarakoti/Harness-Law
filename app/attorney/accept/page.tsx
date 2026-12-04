import type { Metadata } from 'next';
import { env } from 'cloudflare:workers';
import { inspectAttorneyInvite } from '@/lib/attorney/invites';
import { BrandLogo } from '@/components/brand-logo';
import AcceptInviteForm from './accept-form';
import styles from '../attorney.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Attorney Registration · Harness Law', robots: { index: false, follow: false } };

export default async function AttorneyAcceptPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const params = await searchParams;
  const token = params.token ?? '';
  let result: { valid: true; attorneyId: string; name: string; email: string } | { valid: false; error: string } = { valid: false, error: 'Service unavailable.' };

  if (env.DB) {
    try {
      result = await inspectAttorneyInvite(env.DB, token);
    } catch {
      result = { valid: false, error: 'Could not verify invitation link.' };
    }
  }

  return (
    <div className={styles.authShell}>
      <section className={styles.authCard}>
        <a href="/" aria-label="Harness Law home"><BrandLogo /></a>
        <span className={styles.pillGold}>ATTORNEY INVITATION</span>
        {result.valid ? (
          <>
            <h1>Complete your attorney registration</h1>
            <p>Welcome, <strong>{result.name}</strong>. Set your password to verify <strong>{result.email}</strong> and open the Attorney Portal.</p>
            <AcceptInviteForm token={token} email={result.email} />
          </>
        ) : (
          <>
            <h1>Invitation unavailable</h1>
            <p>{result.error}</p>
            <div className={styles.actionsRow}>
              <a className={styles.btnPrimary} href="/signin">Go to sign in</a>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
