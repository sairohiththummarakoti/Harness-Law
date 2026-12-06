import AuthForm from '../auth-form';
import { BrandLogo } from "@/components/brand-logo";
import { getAppUser } from '../auth';
import styles from '../entry.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Confirm email change · Harness Law' };

export default async function ConfirmEmailChange() {
  const user = await getAppUser();
  return (
    <div className={styles.entry}>
      <header className={styles.header}>
        <a className={styles.brand} href={user ? '/workspace' : '/'} aria-label={user ? 'Harness Law workspace' : 'Harness Law home'}><BrandLogo /></a>
        <a className={styles.homeLink} href="/account">Account</a>
      </header>
      <main className={styles.authLayout}>
        <section className={styles.authContent} aria-labelledby="confirm-title">
          <div className={styles.cardHeading}>
            <h1 id="confirm-title">Confirm new email</h1>
            <a href="/account">Account</a>
          </div>
          <p className={styles.intro}>
            Review and confirm your new email address. Once confirmed, you will use it to log in.
          </p>
          <AuthForm mode="email-change" />
        </section>
      </main>
      <footer className={styles.footer}><span>© {new Date().getFullYear()} Harness Law</span><a href="/privacy">Privacy</a><a href="/terms">Terms</a></footer>
    </div>
  );
}
