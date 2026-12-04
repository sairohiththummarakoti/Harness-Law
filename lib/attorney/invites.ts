import { acceptAccountConsent } from '../account-consent.ts';
import { authCookie, cookieNames, cookieSecurityForUrl, randomToken, tokenHash } from '../auth/runtime.ts';
import { passwordDigest, sendMail, testLinkEnabled, type PasswordAuthEnv } from '../auth/email-password.ts';
import type { AdminAccess } from '../admin/access.ts';

export type InviteDb = Pick<D1Database, 'prepare' | 'batch'>;

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;
const INVITE_TTL_SECONDS = 48 * 3600;
const SESSION_TTL_SECONDS = 86400;

export class AttorneyInviteError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface AttorneyRecord {
  id: string;
  userId: string | null;
  name: string;
  email: string;
  status: 'invited' | 'active' | 'suspended';
  invitedBy: string;
  createdAt: number;
  activatedAt: number | null;
  updatedAt: number;
}

export async function inviteAttorney(
  db: InviteDb,
  env: PasswordAuthEnv,
  requestUrl: string,
  actor: AdminAccess,
  input: { name?: unknown; email?: unknown },
): Promise<{ attorney: AttorneyRecord; emailDelivered: boolean; inviteUrl?: string; testOnlyLink?: string }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (name.length < 1 || name.length > 200 || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new AttorneyInviteError('Enter a valid attorney name and email address.', 422, 'invalid_fields');
  }

  const now = Math.floor(Date.now() / 1000);
  const existingAttorney = await db.prepare('SELECT id, user_id, name, email, status, invited_by, created_at, activated_at, updated_at FROM attorneys WHERE email = ?')
    .bind(email)
    .first<{ id: string; user_id: string | null; name: string; email: string; status: string; invited_by: string; created_at: number; activated_at: number | null; updated_at: number }>();

  if (existingAttorney && existingAttorney.status === 'active') {
    throw new AttorneyInviteError('An active attorney account already exists for this email.', 409, 'attorney_exists');
  }
  if (existingAttorney && existingAttorney.status === 'suspended') {
    throw new AttorneyInviteError('This attorney is suspended. Reactivate them from the Attorneys tab instead.', 409, 'attorney_suspended');
  }

  const existingPassword = await db.prepare('SELECT user_id FROM password_accounts WHERE email = ?')
    .bind(email)
    .first<{ user_id: string }>();
  if (existingPassword) {
    throw new AttorneyInviteError('This email is already registered as a user account.', 409, 'email_exists');
  }

  const attorneyId = existingAttorney?.id ?? `attorney-${crypto.randomUUID()}`;
  const rawToken = randomToken();
  const digest = await tokenHash(rawToken);
  const expiresAt = now + INVITE_TTL_SECONDS;
  const auditId = `audit-${crypto.randomUUID()}`;

  if (existingAttorney) {
    await db.batch([
      db.prepare('UPDATE attorneys SET name = ?, updated_at = ? WHERE id = ?').bind(name, now, attorneyId),
      db.prepare('UPDATE attorney_invites SET consumed_at = COALESCE(consumed_at, ?) WHERE attorney_id = ? AND consumed_at IS NULL').bind(now, attorneyId),
      db.prepare('INSERT INTO attorney_invites (token_hash, attorney_id, email, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)').bind(digest, attorneyId, email, expiresAt, now),
      db.prepare('INSERT INTO admin_audit (id, action, actor_id, actor_email, target_id, target_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(auditId, 'attorney_invite_resent', actor.userId, actor.email, attorneyId, email, Date.now()),
    ]);
  } else {
    await db.batch([
      db.prepare('INSERT INTO attorneys (id, user_id, name, email, status, invited_by, created_at, activated_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?)').bind(attorneyId, name, email, 'invited', actor.userId, now, now),
      db.prepare('INSERT INTO attorney_invites (token_hash, attorney_id, email, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)').bind(digest, attorneyId, email, expiresAt, now),
      db.prepare('INSERT INTO admin_audit (id, action, actor_id, actor_email, target_id, target_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(auditId, 'attorney_invited', actor.userId, actor.email, attorneyId, email, Date.now()),
    ]);
  }

  const acceptUrl = new URL(`/attorney/accept?token=${encodeURIComponent(rawToken)}`, requestUrl).toString();
  let emailDelivered = true;
  try {
    await sendMail(
      env,
      email,
      'You are invited to Harness Law Attorney Portal',
      `Hello ${name},\n\nAn administrator invited you to join Harness Law as an attorney.\n\nComplete your registration and verify your email within 48 hours:\n${acceptUrl}\n`,
    );
  } catch {
    emailDelivered = false;
  }

  return {
    attorney: {
      id: attorneyId,
      userId: null,
      name,
      email,
      status: 'invited',
      invitedBy: existingAttorney?.invited_by ?? actor.userId,
      createdAt: existingAttorney?.created_at ?? now,
      activatedAt: null,
      updatedAt: now,
    },
    emailDelivered,
    ...(!emailDelivered ? { inviteUrl: acceptUrl } : {}),
    ...(testLinkEnabled(env) ? { testOnlyLink: acceptUrl } : {}),
  };
}

export async function inspectAttorneyInvite(
  db: InviteDb,
  rawToken: string,
  now = Math.floor(Date.now() / 1000),
): Promise<{ valid: true; attorneyId: string; name: string; email: string } | { valid: false; error: string }> {
  const token = rawToken.trim();
  if (!token || token.length > 256) return { valid: false, error: 'The invitation link is invalid.' };
  const digest = await tokenHash(token);
  const row = await db.prepare(`SELECT i.attorney_id, i.email, i.expires_at, i.consumed_at, a.name, a.status
    FROM attorney_invites i
    JOIN attorneys a ON a.id = i.attorney_id
    WHERE i.token_hash = ?`).bind(digest).first<{ attorney_id: string; email: string; expires_at: number; consumed_at: number | null; name: string; status: string }>();

  if (!row) return { valid: false, error: 'This invitation link is invalid or was replaced.' };
  if (row.consumed_at !== null) return { valid: false, error: 'This invitation has already been used. Sign in from the sign-in page.' };
  if (row.expires_at <= now) return { valid: false, error: 'This invitation link has expired. Ask an administrator to resend it.' };
  if (row.status === 'suspended') return { valid: false, error: 'This attorney invitation is no longer active.' };
  return { valid: true, attorneyId: row.attorney_id, name: row.name, email: row.email };
}

export async function acceptAttorneyInvite(
  db: InviteDb,
  requestUrl: string,
  rawToken: string,
  password: string,
  development = process.env.NODE_ENV === 'development',
  now = Math.floor(Date.now() / 1000),
): Promise<{ userId: string; name: string; email: string; headers: Headers; redirectTo: string }> {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    throw new AttorneyInviteError('Choose a password of at least 8 characters.', 422, 'invalid_password');
  }
  const secure = cookieSecurityForUrl(requestUrl, development);
  if (secure === null) {
    throw new AttorneyInviteError('A secure connection is required.', 403, 'https_required');
  }
  const inspected = await inspectAttorneyInvite(db, rawToken, now);
  if (!inspected.valid) {
    throw new AttorneyInviteError(inspected.error, 400, 'invalid_invite');
  }
  const existingPassword = await db.prepare('SELECT user_id FROM password_accounts WHERE email = ?')
    .bind(inspected.email)
    .first<{ user_id: string }>();
  if (existingPassword) {
    throw new AttorneyInviteError('An account with this email already exists. Sign in instead.', 409, 'email_exists');
  }

  const userId = `password:${crypto.randomUUID()}`;
  const hash = await passwordDigest(password);
  const nowIso = new Date(now * 1000).toISOString();
  const sessionToken = randomToken();
  const sessionDigest = await tokenHash(sessionToken);

  const tokenDigest = await tokenHash(rawToken.trim());
  const consumed = await db.prepare('UPDATE attorney_invites SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?')
    .bind(now, tokenDigest, now)
    .run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    throw new AttorneyInviteError('This invitation link is no longer valid.', 400, 'invalid_invite');
  }

  try {
    await db.batch([
      db.prepare('INSERT INTO password_accounts (user_id, name, email, password_hash, verified_at, terms_accepted_at, terms_version, privacy_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(userId, inspected.name, inspected.email, hash, now, now, 'attorney-portal-v1', 'attorney-portal-v1', now),
      db.prepare('UPDATE attorneys SET user_id = ?, status = ?, activated_at = ?, updated_at = ? WHERE id = ?')
        .bind(userId, 'active', now, now, inspected.attorneyId),
      db.prepare('INSERT INTO account_intake_entries (owner_id, first_seen_at, first_shown_at, flow_version, core_completed_at, evidence_completed_at) VALUES (?, ?, ?, 2, ?, ?)')
        .bind(userId, nowIso, nowIso, nowIso, nowIso),
      db.prepare('INSERT INTO password_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .bind(sessionDigest, userId, now + SESSION_TTL_SECONDS),
    ]);
    await acceptAccountConsent(db, userId, 'attorney-invite', nowIso);
  } catch (err) {
    await db.prepare('UPDATE attorney_invites SET consumed_at = NULL WHERE token_hash = ? AND consumed_at = ?').bind(tokenDigest, now).run().catch(() => undefined);
    throw err;
  }

  const sessionName = secure ? '__Host-harness_password_session' : 'harness_password_session_dev';
  const headers = new Headers();
  headers.append('Set-Cookie', authCookie(sessionName, sessionToken, SESSION_TTL_SECONDS, secure));
  headers.append('Set-Cookie', authCookie(cookieNames(secure).provider, 'password', 400 * 24 * 60 * 60, secure));

  return {
    userId,
    name: inspected.name,
    email: inspected.email,
    headers,
    redirectTo: '/attorney',
  };
}
