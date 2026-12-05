import type { CaseState } from '../model.ts';
import { AttorneyCaseError } from './cases.ts';

export type AttorneyPortalDb = Pick<D1Database, 'prepare' | 'batch'>;

export interface AttorneyTaskRecord {
  id: string;
  attorneyId: string;
  caseId: string | null;
  title: string;
  category: 'review_evidence' | 'approve_mapping' | 'edit_draft' | 'deadline' | 'meeting';
  dueAt: string | null;
  priority: 'high' | 'normal';
  status: 'pending' | 'completed';
  createdAt: number;
}

export interface ClientMessageRecord {
  id: string;
  caseId: string;
  ownerId: string;
  senderRole: 'attorney' | 'applicant';
  senderId: string;
  senderName: string;
  body: string;
  createdAt: number;
}

export interface PortalCaseItem {
  assignmentId: string;
  caseId: string;
  ownerId: string;
  caseName: string;
  applicantName: string;
  applicantEmail: string;
  visaType: string;
  field: string;
  stage: 'active' | 'pending' | 'under_review' | 'completed';
  criteriaCount: number;
  evidenceCount: number;
  pendingClaimsCount: number;
  reviewedClaimsCount: number;
  unresolvedFactsCount: number;
  assignedAt: number;
  adminNote: string | null;
  updatedAt: string;
  state: CaseState;
}

export interface LegalGuidanceSnapshot {
  sourceId: string;
  title: string;
  sourceUrl: string;
  updatedDate: string | null;
  checkedAt: string;
  summary: string;
}

export type EvidenceReviewStatus =
  | 'not_reviewed'
  | 'under_review'
  | 'accepted'
  | 'needs_clarification'
  | 'rejected'
  | 'superseded';

export interface EvidenceReviewRecord {
  id: string;
  caseId: string;
  objectId: string;
  attorneyId: string;
  reviewStatus: EvidenceReviewStatus;
  roleTier: 'primary' | 'supporting';
  associatedCriteria: string[];
  aiSuggestionStatus: 'pending' | 'accepted' | 'rejected';
  extractedVerified: boolean;
  weaknesses: string;
  missingProof: string;
  updatedAt: number;
}

export interface EvidenceAnnotationRecord {
  id: string;
  caseId: string;
  objectId: string;
  attorneyId: string;
  page: number;
  color: 'blue' | 'red' | 'green' | 'amber' | 'violet';
  kind: 'highlight' | 'comment' | 'note';
  quote: string;
  comment: string;
  createdAt: number;
}

export async function getAttorneyPortalData(db: AttorneyPortalDb, attorneyId: string) {
  const { results: caseRows } = await db.prepare(`
    SELECT a.id AS assignment_id, a.case_id, a.owner_id, a.admin_note, a.assigned_at,
           c.revision, c.state_json, c.updated_at,
           COALESCE(u.display_name, p.name, '') AS user_name,
           COALESCE(u.email, p.email, '') AS user_email
    FROM case_assignments a
    JOIN cases c ON c.owner_id = a.owner_id AND c.case_id = a.case_id
    LEFT JOIN analytics_users u ON u.user_id = a.owner_id
    LEFT JOIN password_accounts p ON p.user_id = a.owner_id
    WHERE a.attorney_id = ? AND a.status = 'active'
    ORDER BY a.assigned_at DESC
  `).bind(attorneyId).all<{
    assignment_id: string;
    case_id: string;
    owner_id: string;
    admin_note: string | null;
    assigned_at: number;
    revision: number;
    state_json: string;
    updated_at: string;
    user_name: string;
    user_email: string;
  }>();

  const cases: PortalCaseItem[] = [];
  for (const row of caseRows ?? []) {
    let state: CaseState;
    try {
      state = JSON.parse(row.state_json) as CaseState;
    } catch {
      continue;
    }
    state.revision = row.revision;
    const allClaims = [
      ...Object.values(state.runs || {}).flatMap(r => r.result?.claims || []),
      ...(state.composition?.claims || []),
    ];
    const reviewedClaimsCount = allClaims.filter(c => c.reviewStatus === 'attorney_reviewed').length;
    const pendingClaimsCount = allClaims.filter(c => c.reviewStatus !== 'attorney_reviewed').length;
    const unresolvedFactsCount = (state.facts || []).filter(f => f.status === 'unresolved' || f.status === 'issue').length;
    const evidenceCount = (state.documents || []).filter(d => !d.sample).length;

    let stage: PortalCaseItem['stage'] = 'active';
    if (allClaims.length > 0 && pendingClaimsCount === 0 && unresolvedFactsCount === 0) {
      stage = 'completed';
    } else if (pendingClaimsCount > 0) {
      stage = 'under_review';
    } else if (evidenceCount === 0 || (state.criteria || []).length === 0) {
      stage = 'pending';
    }

    cases.push({
      assignmentId: row.assignment_id,
      caseId: row.case_id,
      ownerId: row.owner_id,
      caseName: state.name || 'EB-1A preparation',
      applicantName: state.profile?.fullName || row.user_name || 'Applicant',
      applicantEmail: state.profile?.email || row.user_email || '',
      visaType: state.intake?.answers?.visaType?.toUpperCase() || 'EB-1A',
      field: state.professional?.field || state.intake?.answers?.field || '',
      stage,
      criteriaCount: state.criteria?.length ?? 0,
      evidenceCount,
      pendingClaimsCount,
      reviewedClaimsCount,
      unresolvedFactsCount,
      assignedAt: row.assigned_at,
      adminNote: row.admin_note,
      updatedAt: row.updated_at,
      state,
    });
  }

  const { results: taskRows } = await db.prepare(`
    SELECT id, attorney_id, case_id, title, category, due_at, priority, status, created_at
    FROM attorney_tasks
    WHERE attorney_id = ?
    ORDER BY status ASC, COALESCE(due_at, '9999-12-31') ASC, created_at DESC
    LIMIT 200
  `).bind(attorneyId).all<{
    id: string;
    attorney_id: string;
    case_id: string | null;
    title: string;
    category: AttorneyTaskRecord['category'];
    due_at: string | null;
    priority: AttorneyTaskRecord['priority'];
    status: AttorneyTaskRecord['status'];
    created_at: number;
  }>();

  const { results: reviewRows } = await db.prepare(`
    SELECT r.id, r.case_id, r.attorney_id, r.target_type, r.target_id, r.status, r.note, r.created_at
    FROM attorney_reviews r
    JOIN case_assignments a ON a.case_id = r.case_id AND a.attorney_id = ? AND a.status = 'active'
    ORDER BY r.created_at DESC
    LIMIT 50
  `).bind(attorneyId).all<{
    id: string;
    case_id: string;
    attorney_id: string;
    target_type: string;
    target_id: string;
    status: string;
    note: string;
    created_at: number;
  }>();

  const { results: messageRows } = await db.prepare(`
    SELECT m.id, m.case_id, m.owner_id, m.sender_role, m.sender_id, m.sender_name, m.body, m.created_at
    FROM client_messages m
    JOIN case_assignments a ON a.case_id = m.case_id AND a.attorney_id = ? AND a.status = 'active'
    ORDER BY m.created_at ASC
    LIMIT 200
  `).bind(attorneyId).all<{
    id: string;
    case_id: string;
    owner_id: string;
    sender_role: 'attorney' | 'applicant';
    sender_id: string;
    sender_name: string;
    body: string;
    created_at: number;
  }>();

  let guidance: LegalGuidanceSnapshot[] = [];
  try {
    const { results: snapRows } = await db.prepare(`
      SELECT source_id, title, source_url, updated_date, checked_at, last_change_summary
      FROM uscis_source_snapshots
      ORDER BY checked_at DESC
      LIMIT 10
    `).bind().all<{
      source_id: string;
      title: string;
      source_url: string;
      updated_date: string | null;
      checked_at: string;
      last_change_summary: string | null;
    }>();
    guidance = (snapRows ?? []).map(s => ({
      sourceId: s.source_id,
      title: s.title,
      sourceUrl: s.source_url,
      updatedDate: s.updated_date,
      checkedAt: s.checked_at,
      summary: s.last_change_summary || 'USCIS official source monitored.',
    }));
  } catch {
    guidance = [];
  }

  return {
    cases,
    tasks: (taskRows ?? []).map(t => ({
      id: t.id,
      attorneyId: t.attorney_id,
      caseId: t.case_id,
      title: t.title,
      category: t.category,
      dueAt: t.due_at,
      priority: t.priority,
      status: t.status,
      createdAt: t.created_at,
    })),
    reviews: (reviewRows ?? []).map(r => ({
      id: r.id,
      caseId: r.case_id,
      attorneyId: r.attorney_id,
      targetType: r.target_type,
      targetId: r.target_id,
      status: r.status,
      note: r.note,
      createdAt: r.created_at,
    })),
    messages: (messageRows ?? []).map(m => ({
      id: m.id,
      caseId: m.case_id,
      ownerId: m.owner_id,
      senderRole: m.sender_role,
      senderId: m.sender_id,
      senderName: m.sender_name,
      body: m.body,
      createdAt: m.created_at,
    })),
    guidance,
    evidenceReviews: await listEvidenceReviewsForAttorney(db, attorneyId),
    evidenceAnnotations: await listEvidenceAnnotationsForAttorney(db, attorneyId),
  };
}

async function listEvidenceReviewsForAttorney(db: AttorneyPortalDb, attorneyId: string): Promise<EvidenceReviewRecord[]> {
  try {
    const { results } = await db.prepare(`
      SELECT er.id, er.case_id, er.object_id, er.attorney_id, er.review_status, er.role_tier,
             er.associated_criteria_json, er.ai_suggestion_status, er.extracted_verified,
             er.weaknesses, er.missing_proof, er.updated_at
      FROM evidence_reviews er
      JOIN case_assignments a ON a.case_id = er.case_id AND a.attorney_id = ? AND a.status = 'active'
      ORDER BY er.updated_at DESC
    `).bind(attorneyId).all<{
      id: string; case_id: string; object_id: string; attorney_id: string;
      review_status: EvidenceReviewStatus; role_tier: 'primary' | 'supporting';
      associated_criteria_json: string; ai_suggestion_status: 'pending' | 'accepted' | 'rejected';
      extracted_verified: number; weaknesses: string; missing_proof: string; updated_at: number;
    }>();
    return (results ?? []).map(r => {
      let criteria: string[] = [];
      try { criteria = JSON.parse(r.associated_criteria_json) as string[]; } catch { criteria = []; }
      return {
        id: r.id,
        caseId: r.case_id,
        objectId: r.object_id,
        attorneyId: r.attorney_id,
        reviewStatus: r.review_status,
        roleTier: r.role_tier,
        associatedCriteria: Array.isArray(criteria) ? criteria : [],
        aiSuggestionStatus: r.ai_suggestion_status,
        extractedVerified: r.extracted_verified === 1,
        weaknesses: r.weaknesses,
        missingProof: r.missing_proof,
        updatedAt: r.updated_at,
      };
    });
  } catch {
    return [];
  }
}

async function listEvidenceAnnotationsForAttorney(db: AttorneyPortalDb, attorneyId: string): Promise<EvidenceAnnotationRecord[]> {
  try {
    const { results } = await db.prepare(`
      SELECT ea.id, ea.case_id, ea.object_id, ea.attorney_id, ea.page, ea.color, ea.kind, ea.quote, ea.comment, ea.created_at
      FROM evidence_annotations ea
      JOIN case_assignments a ON a.case_id = ea.case_id AND a.attorney_id = ? AND a.status = 'active'
      ORDER BY ea.page ASC, ea.created_at ASC
      LIMIT 500
    `).bind(attorneyId).all<{
      id: string; case_id: string; object_id: string; attorney_id: string;
      page: number; color: EvidenceAnnotationRecord['color']; kind: EvidenceAnnotationRecord['kind'];
      quote: string; comment: string; created_at: number;
    }>();
    return (results ?? []).map(a => ({
      id: a.id,
      caseId: a.case_id,
      objectId: a.object_id,
      attorneyId: a.attorney_id,
      page: a.page,
      color: a.color,
      kind: a.kind,
      quote: a.quote,
      comment: a.comment,
      createdAt: a.created_at,
    }));
  } catch {
    return [];
  }
}

export async function saveEvidenceReview(
  db: AttorneyPortalDb,
  attorneyId: string,
  input: {
    caseId?: unknown;
    objectId?: unknown;
    reviewStatus?: unknown;
    roleTier?: unknown;
    associatedCriteria?: unknown;
    aiSuggestionStatus?: unknown;
    extractedVerified?: unknown;
    weaknesses?: unknown;
    missingProof?: unknown;
  },
) {
  const caseId = typeof input.caseId === 'string' ? input.caseId.trim() : '';
  const objectId = typeof input.objectId === 'string' ? input.objectId.trim() : '';
  if (!caseId || !objectId) throw new AttorneyCaseError('caseId and objectId are required.', 400, 'invalid_evidence');
  const assigned = await db.prepare('SELECT id FROM case_assignments WHERE attorney_id = ? AND case_id = ? AND status = ?')
    .bind(attorneyId, caseId, 'active').first<{ id: string }>();
  if (!assigned) throw new AttorneyCaseError('This case is not assigned to you.', 403, 'assignment_required');

  const allowedStatuses: EvidenceReviewStatus[] = ['not_reviewed', 'under_review', 'accepted', 'needs_clarification', 'rejected', 'superseded'];
  const reviewStatus = allowedStatuses.includes(input.reviewStatus as EvidenceReviewStatus)
    ? (input.reviewStatus as EvidenceReviewStatus) : 'under_review';
  const roleTier = input.roleTier === 'supporting' ? 'supporting' : 'primary';
  const associatedCriteria = Array.isArray(input.associatedCriteria)
    ? input.associatedCriteria.filter((v): v is string => typeof v === 'string' && /^C\d{2}$/.test(v))
    : [];
  const aiSuggestionStatus = input.aiSuggestionStatus === 'accepted' || input.aiSuggestionStatus === 'rejected'
    ? input.aiSuggestionStatus : 'pending';
  const extractedVerified = input.extractedVerified === true ? 1 : 0;
  const weaknesses = typeof input.weaknesses === 'string' ? input.weaknesses.trim().slice(0, 4000) : '';
  const missingProof = typeof input.missingProof === 'string' ? input.missingProof.trim().slice(0, 4000) : '';
  const now = Math.floor(Date.now() / 1000);

  await db.prepare(`
    INSERT INTO evidence_reviews (id, case_id, object_id, attorney_id, review_status, role_tier, associated_criteria_json, ai_suggestion_status, extracted_verified, weaknesses, missing_proof, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(case_id, object_id) DO UPDATE SET
      attorney_id = excluded.attorney_id,
      review_status = excluded.review_status,
      role_tier = excluded.role_tier,
      associated_criteria_json = excluded.associated_criteria_json,
      ai_suggestion_status = excluded.ai_suggestion_status,
      extracted_verified = excluded.extracted_verified,
      weaknesses = excluded.weaknesses,
      missing_proof = excluded.missing_proof,
      updated_at = excluded.updated_at
  `).bind(
    `er-${crypto.randomUUID()}`, caseId, objectId, attorneyId, reviewStatus, roleTier,
    JSON.stringify(associatedCriteria), aiSuggestionStatus, extractedVerified, weaknesses, missingProof, now,
  ).run();
}

export async function addEvidenceAnnotation(
  db: AttorneyPortalDb,
  attorneyId: string,
  input: {
    caseId?: unknown;
    objectId?: unknown;
    page?: unknown;
    color?: unknown;
    kind?: unknown;
    quote?: unknown;
    comment?: unknown;
  },
) {
  const caseId = typeof input.caseId === 'string' ? input.caseId.trim() : '';
  const objectId = typeof input.objectId === 'string' ? input.objectId.trim() : '';
  if (!caseId || !objectId) throw new AttorneyCaseError('caseId and objectId are required.', 400, 'invalid_annotation');
  const assigned = await db.prepare('SELECT id FROM case_assignments WHERE attorney_id = ? AND case_id = ? AND status = ?')
    .bind(attorneyId, caseId, 'active').first<{ id: string }>();
  if (!assigned) throw new AttorneyCaseError('This case is not assigned to you.', 403, 'assignment_required');

  const page = typeof input.page === 'number' && Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
  const color = ['blue', 'red', 'green', 'amber', 'violet'].includes(String(input.color))
    ? (input.color as EvidenceAnnotationRecord['color']) : 'violet';
  const kind = ['highlight', 'comment', 'note'].includes(String(input.kind))
    ? (input.kind as EvidenceAnnotationRecord['kind']) : 'comment';
  const quote = typeof input.quote === 'string' ? input.quote.trim().slice(0, 2000) : '';
  const comment = typeof input.comment === 'string' ? input.comment.trim().slice(0, 2000) : '';
  if (!quote && !comment) throw new AttorneyCaseError('Enter highlighted text or a comment.', 422, 'invalid_annotation');

  const now = Math.floor(Date.now() / 1000);
  await db.prepare(`
    INSERT INTO evidence_annotations (id, case_id, object_id, attorney_id, page, color, kind, quote, comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(`ann-${crypto.randomUUID()}`, caseId, objectId, attorneyId, page, color, kind, quote, comment, now).run();
}

export async function deleteEvidenceAnnotation(db: AttorneyPortalDb, attorneyId: string, annotationId: string) {
  if (!annotationId.trim()) throw new AttorneyCaseError('annotationId is required.', 400, 'invalid_annotation');
  await db.prepare('DELETE FROM evidence_annotations WHERE id = ? AND attorney_id = ?').bind(annotationId.trim(), attorneyId).run();
}

export async function createAttorneyTask(
  db: AttorneyPortalDb,
  attorneyId: string,
  input: { title?: unknown; category?: unknown; dueAt?: unknown; priority?: unknown; caseId?: unknown },
) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const category = typeof input.category === 'string' && ['review_evidence', 'approve_mapping', 'edit_draft', 'deadline', 'meeting'].includes(input.category)
    ? (input.category as AttorneyTaskRecord['category'])
    : 'review_evidence';
  const dueAt = typeof input.dueAt === 'string' && input.dueAt.trim() ? input.dueAt.trim().slice(0, 32) : null;
  const priority = input.priority === 'high' ? 'high' : 'normal';
  const caseId = typeof input.caseId === 'string' && input.caseId.trim() ? input.caseId.trim() : null;

  if (!title || title.length > 300) throw new AttorneyCaseError('Enter a task title (1–300 characters).', 422, 'invalid_task');
  if (caseId) {
    const assigned = await db.prepare('SELECT id FROM case_assignments WHERE attorney_id = ? AND case_id = ? AND status = ?')
      .bind(attorneyId, caseId, 'active').first<{ id: string }>();
    if (!assigned) throw new AttorneyCaseError('Cannot link task to an unassigned case.', 403, 'assignment_required');
  }

  const now = Math.floor(Date.now() / 1000);
  await db.prepare('INSERT INTO attorney_tasks (id, attorney_id, case_id, title, category, due_at, priority, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(`task-${crypto.randomUUID()}`, attorneyId, caseId, title, category, dueAt, priority, 'pending', now)
    .run();
}

export async function toggleAttorneyTask(db: AttorneyPortalDb, attorneyId: string, taskId: string, status: 'pending' | 'completed') {
  if (!taskId.trim()) throw new AttorneyCaseError('Task ID is required.', 400, 'invalid_task');
  const res = await db.prepare('UPDATE attorney_tasks SET status = ? WHERE id = ? AND attorney_id = ?')
    .bind(status, taskId.trim(), attorneyId)
    .run();
  if ((res.meta?.changes ?? 0) !== 1) throw new AttorneyCaseError('Task not found.', 404, 'task_not_found');
}

export async function sendAttorneyClientMessage(
  db: AttorneyPortalDb,
  attorney: { attorneyId: string; userId: string; name: string },
  caseId: string,
  body: string,
) {
  const text = body.trim();
  if (!caseId.trim() || !text || text.length > 4000) {
    throw new AttorneyCaseError('Select a case and enter a message (1–4000 characters).', 422, 'invalid_message');
  }
  const assigned = await db.prepare('SELECT owner_id FROM case_assignments WHERE attorney_id = ? AND case_id = ? AND status = ?')
    .bind(attorney.attorneyId, caseId.trim(), 'active')
    .first<{ owner_id: string }>();
  if (!assigned) throw new AttorneyCaseError('This case is not assigned to you.', 403, 'assignment_required');

  const now = Math.floor(Date.now() / 1000);
  await db.prepare('INSERT INTO client_messages (id, case_id, owner_id, sender_role, sender_id, sender_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(`msg-${crypto.randomUUID()}`, caseId.trim(), assigned.owner_id, 'attorney', attorney.userId, attorney.name, text, now)
    .run();
}
