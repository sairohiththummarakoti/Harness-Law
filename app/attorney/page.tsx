import type { Metadata } from 'next';
import { Inter, JetBrains_Mono, Source_Serif_4 } from 'next/font/google';
import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { BrandLogo } from '@/components/brand-logo';
import AttorneyDashboard from './attorney-dashboard';
import styles from './attorney.module.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-ui', display: 'swap' });
const sourceSerif = Source_Serif_4({ subsets: ['latin'], variable: '--font-serif', display: 'swap' });
const jetbrainsMono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Attorney Portal · Harness Law', robots: { index: false, follow: false } };

export default async function AttorneyPage() {
  const user = await getAppUser();
  let access = null;
  let unavailable = false;
  try {
    if (!env.DB) throw new Error('Storage unavailable');
    access = user ? await getAttorneyAccess(env.DB, user) : null;
  } catch {
    unavailable = true;
  }

  if (access && user) {
    return (
      <div className={`${inter.variable} ${sourceSerif.variable} ${jetbrainsMono.variable}`}>
        <AttorneyDashboard attorney={access} userId={user.userId} />
      </div>
    );
  }

  return (
    <div className={styles.authShell}>
      <section className={styles.authCard}>
        <a href={user ? '/workspace' : '/'} aria-label="Harness Law"><BrandLogo /></a>
        <span className={styles.pillGold}>ATTORNEY PORTAL</span>
        <h1>{unavailable ? 'Portal temporarily unavailable.' : user ? 'Attorney access required.' : 'Sign in to open the Attorney Portal.'}</h1>
        <p>
          {unavailable
            ? 'Please try again in a moment.'
            : user
              ? 'This portal is restricted to verified attorneys invited by an administrator. Your personal workspace remains available.'
              : 'Use your verified attorney credentials or open your invitation link to activate your account.'}
        </p>
        <div className={styles.actionsRow}>
          <a className={styles.btnPrimary} href={user ? '/workspace' : '/signin'}>{user ? 'Open my workspace' : 'Sign in'}</a>
        </div>
      </section>
    </div>
  );
}
