"use client";

import { UserRound } from "lucide-react";
import AccountSettings from "./settings";
import AccountDrives from "./account-drives";
import OAuthDeleteAccount from "./oauth-delete";
import styles from "./account.module.css";

type AccountUser = {
  userId: string;
  email: string;
  displayName: string;
  provider: "google" | "chatgpt" | "password";
};

export default function AccountPanel({ user, onNavigate, isSample = false }: {
  user: AccountUser | null;
  onNavigate: (page: string) => void;
  isSample?: boolean;
}) {
  const provider = user?.provider === "google" ? "Google" : user?.provider === "password" ? "Email and password" : "ChatGPT";

  return <div className={styles.accountPanel}>
    <div className="page-heading">
      <div>
        <span className="eyebrow">YOUR ACCOUNT</span>
        <h1>Account &amp; security</h1>
        <p className="title-subtitle">Manage your sign-in, security, and account details.</p>
      </div>
    </div>

    {!user ? <section className={styles.card}>
      <h2>Sign in to manage your account</h2>
      <p className={styles.cardDesc}>You’re exploring the fictional sample. Sign in to view your account details and security settings.</p>
      <a href="/signin" className={styles.btnPrimary}>Sign in</a>
    </section> : <>
      <section className={`${styles.card} ${styles.identityCard}`} aria-label="Your signed-in account">
        <span className={styles.identityIcon} aria-hidden="true"><UserRound size={22} /></span>
        <div className={styles.identityCopy}>
          <span className={styles.identityLabel}>Signed in as</span>
          <strong>{user.displayName || user.email}</strong>
          <span className={styles.identityEmail}>{user.email}</span>
        </div>
        <span className={styles.userBadge}>{provider} sign-in</span>
        {isSample && <p className={styles.sampleNote}>You’re exploring a fictional case. These settings apply to your signed-in account shown above.</p>}
      </section>

      <AccountDrives userId={user.userId} onNavigate={onNavigate} />

      {user.provider === "password" ? <AccountSettings email={user.email} /> : <>
        <section className={styles.card}>
          <h2>Sign-in &amp; security</h2>
          <p className={styles.cardDesc}>Your sign-in credentials and email address are managed through your {provider} account.</p>
        </section>
        <OAuthDeleteAccount provider={provider} />
      </>}

      <section className={styles.signOutCard}>
        <div>
          <strong>Sign out</strong>
          <p>End your session on this device.</p>
        </div>
        <form action="/api/auth/logout" method="post" target="_top">
          <button type="submit" className={styles.btnSignOut}>Sign out</button>
        </form>
      </section>
    </>}
  </div>;
}
