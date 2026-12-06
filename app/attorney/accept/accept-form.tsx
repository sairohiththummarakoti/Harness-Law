"use client";

import { useState, type FormEvent } from "react";
import styles from "../attorney.module.css";

export default function AcceptInviteForm({ token, email }: { token: string; email: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/attorney/accept", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json() as { error?: string; redirectTo?: string };
      if (!res.ok) throw new Error(data.error || "Registration failed.");
      window.location.assign(data.redirectTo || "/attorney");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete registration.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
      <label style={{ display: "grid", gap: 4, fontSize: 13, fontWeight: 600 }}>
        Verified email
        <input type="email" value={email} disabled style={{ padding: "9px 10px", border: "1px solid #cbd5e1", borderRadius: 4, background: "#f8fafc" }} />
      </label>
      <label style={{ display: "grid", gap: 4, fontSize: 13, fontWeight: 600 }}>
        Create password
        <input type="password" required minLength={8} maxLength={1024} value={password} onChange={e => setPassword(e.target.value)} placeholder="Minimum 8 characters" style={{ padding: "9px 10px", border: "1px solid #cbd5e1", borderRadius: 4 }} />
      </label>
      <label style={{ display: "grid", gap: 4, fontSize: 13, fontWeight: 600 }}>
        Confirm password
        <input type="password" required minLength={8} maxLength={1024} value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Re-enter password" style={{ padding: "9px 10px", border: "1px solid #cbd5e1", borderRadius: 4 }} />
      </label>
      {error && <div className={styles.errorBox} role="alert">{error}</div>}
      <button type="submit" className={styles.btnPrimary} disabled={busy}>
        {busy ? "Activating account…" : "Verify & open Attorney Portal"}
      </button>
    </form>
  );
}
