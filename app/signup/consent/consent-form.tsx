"use client";

import { useState, type FormEvent } from 'react';
import { STORAGE_CONSENT_VERSION } from '@/lib/account-consent';
import styles from '@/app/entry.module.css';

export default function ConsentForm({ accountId, email }: { accountId: string; email: string }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !checked) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/account/consent', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Harness-Account': accountId },
        body: JSON.stringify({ action: 'accept', accepted: checked, version: STORAGE_CONSENT_VERSION }) });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'Your choice could not be saved. Please try again.');
      window.location.assign('/onboarding');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try again.'); }
    finally { setBusy(false); }
  }
  return <>
    <p className={styles.intro}>One agreement for your preparation workspace.</p>
    <p className={styles.formFootnote}>Signed in as <strong>{email}</strong></p>
    <div className={styles.consentDetails}>
      <h2>Private evidence storage</h2>
      <p>Files you choose to upload or import are saved privately in your Evidence library. You can organize, download, and delete your stored copies.</p>
      <p>Files are not sent to an external AI provider. Server safety scanning and verified evidence extraction are not connected.</p>
      <p>You can withdraw permission in Workspace settings. This stops new uploads and imports; it does not erase files already stored.</p>
    </div>
    <form className={styles.emailForm} onSubmit={event => void save(event)} aria-busy={busy}>
      <label className={styles.termsCheck}>
        <input type="checkbox" required checked={checked} onChange={event => setChecked(event.target.checked)} disabled={busy} />
        <span>I agree to the <a href="/terms" target="_blank" rel="noreferrer">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>, and consent to private storage of the evidence I choose to upload or import.</span>
      </label>
      {error && <p className={styles.formError} role="alert">{error}</p>}
      <button className={styles.primary} type="submit" disabled={busy || !checked}>{busy ? 'Saving…' : 'Agree and continue'}</button>
    </form>
    <form action="/api/auth/logout" method="post" target="_top" className={styles.switchAccount}><button type="submit">Sign out</button></form>
  </>;
}
