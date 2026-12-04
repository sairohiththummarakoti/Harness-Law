import type { AdminAccess } from './access.ts';
import type { CaseState } from '../model.ts';

export type AdminDirectoryDb = Pick<D1Database, 'prepare' | 'batch'>;

export interface AdminAttorneySummary {
  id: string;
  userId: string | null;
  name: string;
  email: string;
  status: 'invited' | 'active' | 'suspended';
  assignedCount: number;
  createdAt: number;
  activatedAt: number | null;
}

export interface AdminUserCaseSummary {
  userId: string;
  name: string;
  email: string;
  provider: string;
  lastSeen: number;
  caseId: string | null;
  caseName: string | null;
  visaType: string | null;
  field: string | null;
  intakeComplete: boolean;
  criteriaCount: number;
  evidenceCount: number;
  assignedAttorneyId: string | null;
  assignedAttorneyName: string | null;
  assignedAttorneyEmail: string | null;
  assignedAt: number | null;
}

export class AdminOperationError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function listAdminAttorneys(db: AdminDirectoryDb): Promise<AdminAttorneySummary[]> {
  const { results } = await db.prepare(`
    SELECT a.id, a.user_id, a.name, a.email, a.status, a.created_at, a.activated_at,
           COUNT(CASE WHEN ca.status = 'active' THEN 1 END) AS assigned_count
    FROM attorneys a
    LEFT JOIN case_assignments ca ON ca.attorney_id = a.id
    GROUP BY a.id
    ORDER BY a.created_at DESC
  `).bind().all<{
    id: string;
    user_id: string | null;
    name: string;
    email: string;
    status: 'invited' | 'active' | 'suspended';
    created_at: number;
    activated_at: number | null;
    assigned_count: number;
  }>();

  return (results ?? []).map(row => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    email: row.email,
    status: row.status,
    assignedCount: Number(row.assigned_count) || 0,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
  }));
}

export async function setAttorneyStatus(
  db: AdminDirectoryDb,
  actor: AdminAccess,
  attorneyId: string,
  status: 'active' | 'suspended',
): Promise<void> {
  const existing = await db.prepare('SELECT id, user_id, email, status FROM attorneys WHERE id = ?')
    .bind(attorneyId)
    .first<{ id: string; user_id: string | null; email: string; status: string }>();
  if (!existing) throw new AdminOperationError('Attorney not found.', 404, 'attorney_not_found');
  if (status === 'active' && !existing.user_id) {
    throw new AdminOperationError('This attorney has not accepted their registration link yet.', 409, 'attorney_unverified');
  }
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare('UPDATE attorneys SET status = ?, updated_at = ? WHERE id = ?').bind(status, now, attorneyId),
    db.prepare('INSERT INTO admin_audit (id, action, actor_id, actor_email, target_id, target_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`audit-${crypto.randomUUID()}`, status === 'suspended' ? 'attorney_suspended' : 'attorney_reactivated', actor.userId, actor.email, attorneyId, existing.email, Date.now()),
  ]);
}

export async function listAdminUserCaseSummaries(db: AdminDirectoryDb, query = ''): Promise<AdminUserCaseSummary[]> {
  const term = query.trim().toLowerCase();
  const { results } = await db.prepare(`
    SELECT u.user_id,
           COALESCE(NULLIF(u.display_name, ''), p.name, '') AS name,
           COALESCE(NULLIF(u.email, ''), p.email, '') AS email,
           u.provider,
           u.last_seen,
           c.case_id,
           c.state_json,
           ca.attorney_id,
           ca.assigned_at,
           at.name AS attorney_name,
           at.email AS attorney_email
    FROM (
      SELECT user_id, display_name, email, provider, last_seen FROM analytics_users
      UNION ALL
      SELECT user_id, name AS display_name, email, 'password' AS provider, created_at * 1000 AS last_seen
      FROM password_accounts
      WHERE user_id NOT IN (SELECT user_id FROM analytics_users)
    ) u
    LEFT JOIN password_accounts p ON p.user_id = u.user_id
    LEFT JOIN cases c ON c.owner_id = u.user_id
    LEFT JOIN case_assignments ca ON ca.case_id = c.case_id AND ca.owner_id = u.user_id AND ca.status = 'active'
    LEFT JOIN attorneys at ON at.id = ca.attorney_id
    WHERE u.user_id NOT IN (SELECT COALESCE(user_id, '') FROM attorneys WHERE user_id IS NOT NULL)
    ORDER BY u.last_seen DESC
    LIMIT 200
  `).bind().all<{
    user_id: string;
    name: string;
    email: string;
    provider: string;
    last_seen: number;
    case_id: string | null;
    state_json: string | null;
    attorney_id: string | null;
    assigned_at: number | null;
    attorney_name: string | null;
    attorney_email: string | null;
  }>();

  const items = (results ?? []).map(row => {
    let state: CaseState | null = null;
    if (row.state_json) {
      try { state = JSON.parse(row.state_json) as CaseState; } catch { state = null; }
    }
    return {
      userId: row.user_id,
      name: state?.profile?.fullName || row.name || row.email,
      email: state?.profile?.email || row.email,
      provider: row.provider,
      lastSeen: Number(row.last_seen) || 0,
      caseId: row.case_id,
      caseName: state?.name ?? null,
      visaType: state?.intake?.answers?.visaType ? state.intake.answers.visaType.toUpperCase() : null,
      field: state?.professional?.field || state?.intake?.answers?.field || null,
      intakeComplete: !!state?.intake?.completedAt,
      criteriaCount: state?.criteria?.length ?? 0,
      evidenceCount: state?.documents?.filter(d => !d.sample).length ?? 0,
      assignedAttorneyId: row.attorney_id,
      assignedAttorneyName: row.attorney_name,
      assignedAttorneyEmail: row.attorney_email,
      assignedAt: row.assigned_at,
    };
  });

  if (!term) return items;
  return items.filter(item =>
    item.name.toLowerCase().includes(term)
    || item.email.toLowerCase().includes(term)
    || (item.field?.toLowerCase().includes(term) ?? false)
    || (item.assignedAttorneyName?.toLowerCase().includes(term) ?? false),
  );
}

export async function assignCaseToAttorney(
  db: AdminDirectoryDb,
  actor: AdminAccess,
  input: { ownerId?: unknown; caseId?: unknown; attorneyId?: unknown; adminNote?: unknown },
): Promise<void> {
  const ownerId = typeof input.ownerId === 'string' ? input.ownerId.trim() : '';
  const caseId = typeof input.caseId === 'string' ? input.caseId.trim() : '';
  const attorneyId = typeof input.attorneyId === 'string' ? input.attorneyId.trim() : '';
  const adminNote = typeof input.adminNote === 'string' ? input.adminNote.trim().slice(0, 1000) : '';

  if (!ownerId || !caseId || !attorneyId) {
    throw new AdminOperationError('Select a user case and an active attorney.', 422, 'invalid_assignment');
  }

  const [caseRow, attorneyRow] = await Promise.all([
    db.prepare('SELECT owner_id, case_id FROM cases WHERE owner_id = ? AND case_id = ?').bind(ownerId, caseId).first<{ owner_id: string; case_id: string }>(),
    db.prepare('SELECT id, email, status FROM attorneys WHERE id = ?').bind(attorneyId).first<{ id: string; email: string; status: string }>(),
  ]);

  if (!caseRow) throw new AdminOperationError('User case not found.', 404, 'case_not_found');
  if (!attorneyRow || attorneyRow.status !== 'active') {
    throw new AdminOperationError('Only active verified attorneys can be assigned cases.', 409, 'attorney_not_active');
  }

  const now = Math.floor(Date.now() / 1000);
  const assignmentId = `asgn-${crypto.randomUUID()}`;
  await db.batch([
    db.prepare('UPDATE case_assignments SET status = ?, updated_at = ? WHERE case_id = ? AND owner_id = ? AND status = ?')
      .bind('unassigned', now, caseId, ownerId, 'active'),
    db.prepare('INSERT INTO case_assignments (id, case_id, owner_id, attorney_id, assigned_by, status, admin_note, assigned_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(assignmentId, caseId, ownerId, attorneyId, actor.userId, 'active', adminNote || null, now, now),
    db.prepare('INSERT INTO admin_audit (id, action, actor_id, actor_email, target_id, target_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`audit-${crypto.randomUUID()}`, 'case_assigned', actor.userId, actor.email, caseId, attorneyRow.email, Date.now()),
  ]);
}

export async function unassignCaseFromAttorney(
  db: AdminDirectoryDb,
  actor: AdminAccess,
  caseId: string,
  ownerId: string,
): Promise<void> {
  if (!caseId || !ownerId) throw new AdminOperationError('Missing caseId or ownerId.', 400, 'invalid_assignment');
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare('UPDATE case_assignments SET status = ?, updated_at = ? WHERE case_id = ? AND owner_id = ? AND status = ?')
      .bind('unassigned', now, caseId, ownerId, 'active'),
    db.prepare('INSERT INTO admin_audit (id, action, actor_id, actor_email, target_id, target_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`audit-${crypto.randomUUID()}`, 'case_unassigned', actor.userId, actor.email, caseId, ownerId, Date.now()),
  ]);
}
