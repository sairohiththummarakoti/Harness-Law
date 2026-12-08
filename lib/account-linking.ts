import type { AppUser } from './identity.ts';

export type AccountLinkDb = Pick<D1Database, 'prepare'>;

/**
 * Resolves a verified authenticated user (Google or verified Password) to a
 * single canonical `userId` for that verified email address so switching sign-in
 * methods or resetting a password never splits the user into a second account.
 *
 * Unverified password accounts are never linked.
 */
export async function resolveCanonicalUserId(db: AccountLinkDb, user: AppUser): Promise<AppUser> {
  const email = user.email.trim().toLowerCase();
  if (!email) return user;

  const candidates = new Set<string>([user.userId]);

  try {
    const { results } = await db.prepare(
      'SELECT user_id FROM password_accounts WHERE LOWER(email) = ? AND verified_at IS NOT NULL',
    ).bind(email).all<{ user_id: string }>();
    for (const r of results ?? []) if (r.user_id) candidates.add(r.user_id);
  } catch { /* Table may be absent in minimal test schemas. */ }

  try {
    const { results } = await db.prepare(
      'SELECT DISTINCT user_id FROM auth_sessions WHERE LOWER(email) = ?',
    ).bind(email).all<{ user_id: string }>();
    for (const r of results ?? []) if (r.user_id) candidates.add(r.user_id);
  } catch { /* Optional table. */ }

  try {
    const { results } = await db.prepare(
      'SELECT user_id FROM analytics_users WHERE LOWER(email) = ?',
    ).bind(email).all<{ user_id: string }>();
    for (const r of results ?? []) if (r.user_id) candidates.add(r.user_id);
  } catch { /* Optional table. */ }

  try {
    const activeAttorney = await db.prepare(
      'SELECT user_id FROM attorneys WHERE LOWER(email) = ? AND status = ? AND user_id IS NOT NULL LIMIT 1',
    ).bind(email, 'active').first<{ user_id: string }>();
    if (activeAttorney?.user_id) {
      return { ...user, userId: activeAttorney.user_id };
    }
  } catch { /* Optional table. */ }

  if (candidates.size <= 1) return user;

  const list = Array.from(candidates);
  const placeholders = list.map(() => '?').join(', ');

  try {
    const existingCase = await db.prepare(`
      SELECT owner_id FROM cases
      WHERE owner_id IN (${placeholders})
      ORDER BY revision DESC, updated_at ASC
      LIMIT 1
    `).bind(...list).first<{ owner_id: string }>();
    if (existingCase?.owner_id) {
      return { ...user, userId: existingCase.owner_id };
    }
  } catch { /* Optional table. */ }

  try {
    const existingConsent = await db.prepare(`
      SELECT owner_id FROM account_storage_consents
      WHERE owner_id IN (${placeholders}) AND accepted_at IS NOT NULL AND revoked_at IS NULL
      ORDER BY accepted_at ASC
      LIMIT 1
    `).bind(...list).first<{ owner_id: string }>();
    if (existingConsent?.owner_id) {
      return { ...user, userId: existingConsent.owner_id };
    }
  } catch { /* Optional table. */ }

  try {
    const firstPassword = await db.prepare(
      'SELECT user_id FROM password_accounts WHERE LOWER(email) = ? AND verified_at IS NOT NULL ORDER BY created_at ASC LIMIT 1',
    ).bind(email).first<{ user_id: string }>();
    if (firstPassword?.user_id) {
      return { ...user, userId: firstPassword.user_id };
    }
  } catch { /* Optional table. */ }

  return user;
}
