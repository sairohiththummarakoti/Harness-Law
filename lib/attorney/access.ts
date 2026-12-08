import type { AppUser } from '../identity.ts';

export type AttorneyDatabase = Pick<D1Database, 'prepare' | 'batch'>;

export interface AttorneyAccess {
  attorneyId: string;
  userId: string;
  name: string;
  email: string;
  status: 'active';
}

interface AttorneyRow {
  id: string;
  user_id: string | null;
  name: string;
  email: string;
  status: string;
}

/** Verify whether the signed-in user is an active attorney. */
export async function getAttorneyAccess(db: AttorneyDatabase, user: AppUser | null): Promise<AttorneyAccess | null> {
  if (!user || !user.userId) return null;
  try {
    let row = await db.prepare('SELECT id, user_id, name, email, status FROM attorneys WHERE user_id = ?')
      .bind(user.userId)
      .first<AttorneyRow>();
    if (!row && user.email) {
      row = await db.prepare('SELECT id, user_id, name, email, status FROM attorneys WHERE LOWER(email) = ? AND status = ?')
        .bind(user.email.trim().toLowerCase(), 'active')
        .first<AttorneyRow>();
    }
    if (!row || row.status !== 'active' || !row.user_id) return null;
    return {
      attorneyId: row.id,
      userId: row.user_id,
      name: row.name,
      email: row.email,
      status: 'active',
    };
  } catch {
    return null;
  }
}
