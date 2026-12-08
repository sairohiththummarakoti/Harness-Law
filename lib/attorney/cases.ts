import type { CaseState, ReviewStatus, SupportStatus } from '../model.ts';
import type { EvidenceBlobStore } from '../evidence-storage.ts';

export type AttorneyCaseDb = Pick<D1Database, 'prepare' | 'batch'>;

export interface AssignedCaseSummary {
  assignmentId: string;
  caseId: string;
  ownerId: string;
  caseName: string;
  applicantName: string;
  applicantEmail: string;
  visaType: string;
  field: string;
  criteriaCount: number;
  evidenceCount: number;
  assignedAt: number;
  adminNote: string | null;
  updatedAt: string;
}

export interface AttorneyReviewRecord {
  id: string;
  caseId: string;
  attorneyId: string;
  targetType: 'case' | 'criterion' | 'claim' | 'document';
  targetId: string;
  status: 'approved' | 'needs_revision' | 'comment';
  note: string;
  createdAt: number;
}

export class AttorneyCaseError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function listAssignedCases(db: AttorneyCaseDb, attorneyId: string): Promise<AssignedCaseSummary[]> {
  const { results } = await db.prepare(`
    SELECT a.id AS assignment_id, a.case_id, a.owner_id, a.admin_note, a.assigned_at,
           c.state_json, c.updated_at,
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
    state_json: string;
    updated_at: string;
    user_name: string;
    user_email: string;
  }>();

  return (results ?? []).map(row => {
    let parsed: CaseState | null = null;
    try { parsed = JSON.parse(row.state_json) as CaseState; } catch { parsed = null; }
    return {
      assignmentId: row.assignment_id,
      caseId: row.case_id,
      ownerId: row.owner_id,
      caseName: parsed?.name || 'EB-1A preparation',
      applicantName: parsed?.profile?.fullName || row.user_name || 'Applicant',
      applicantEmail: parsed?.profile?.email || row.user_email || '',
      visaType: parsed?.intake?.answers?.visaType?.toUpperCase() || 'EB-1A',
      field: parsed?.professional?.field || parsed?.intake?.answers?.field || '',
      criteriaCount: parsed?.criteria?.length ?? 0,
      evidenceCount: parsed?.documents?.filter(d => !d.sample).length ?? 0,
      assignedAt: row.assigned_at,
      adminNote: row.admin_note,
      updatedAt: row.updated_at,
    };
  });
}

async function requireActiveAssignment(db: AttorneyCaseDb, attorneyId: string, caseId: string) {
  const row = await db.prepare(`
    SELECT a.id AS assignment_id, a.case_id, a.owner_id, a.admin_note, a.assigned_at,
           c.revision, c.state_json, c.updated_at,
           COALESCE(u.display_name, p.name, '') AS user_name,
           COALESCE(u.email, p.email, '') AS user_email
    FROM case_assignments a
    JOIN cases c ON c.owner_id = a.owner_id AND c.case_id = a.case_id
    LEFT JOIN analytics_users u ON u.user_id = a.owner_id
    LEFT JOIN password_accounts p ON p.user_id = a.owner_id
    WHERE a.attorney_id = ? AND a.case_id = ? AND a.status = 'active'
  `).bind(attorneyId, caseId).first<{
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
  if (!row) throw new AttorneyCaseError('This case is not assigned to you.', 403, 'assignment_required');
  let state: CaseState;
  try {
    state = JSON.parse(row.state_json) as CaseState;
  } catch {
    throw new AttorneyCaseError('Case data could not be read.', 500, 'invalid_case');
  }
  state.revision = row.revision;
  return { row, state };
}

export async function getAssignedCaseDetail(db: AttorneyCaseDb, attorneyId: string, caseId: string) {
  const { row, state } = await requireActiveAssignment(db, attorneyId, caseId);
  const { results } = await db.prepare(`
    SELECT id, case_id, attorney_id, target_type, target_id, status, note, created_at
    FROM attorney_reviews
    WHERE case_id = ?
    ORDER BY created_at DESC
    LIMIT 200
  `).bind(caseId).all<{
    id: string;
    case_id: string;
    attorney_id: string;
    target_type: AttorneyReviewRecord['targetType'];
    target_id: string;
    status: AttorneyReviewRecord['status'];
    note: string;
    created_at: number;
  }>();

  return {
    assignment: {
      assignmentId: row.assignment_id,
      caseId: row.case_id,
      ownerId: row.owner_id,
      adminNote: row.admin_note,
      assignedAt: row.assigned_at,
      applicantName: state.profile?.fullName || row.user_name || 'Applicant',
      applicantEmail: state.profile?.email || row.user_email || '',
    },
    state,
    reviews: (results ?? []).map(r => ({
      id: r.id,
      caseId: r.case_id,
      attorneyId: r.attorney_id,
      targetType: r.target_type,
      targetId: r.target_id,
      status: r.status,
      note: r.note,
      createdAt: r.created_at,
    })),
  };
}

export async function saveAttorneyReview(
  db: AttorneyCaseDb,
  attorneyId: string,
  caseId: string,
  input: {
    targetType?: unknown;
    targetId?: unknown;
    status?: unknown;
    note?: unknown;
    claimReviewStatus?: unknown;
    claimSupportStatus?: unknown;
    claimLocked?: unknown;
  },
) {
  const targetType = input.targetType;
  const targetId = typeof input.targetId === 'string' ? input.targetId.trim() : '';
  const status = input.status;
  const note = typeof input.note === 'string' ? input.note.trim() : '';

  if (!['case', 'criterion', 'claim', 'document'].includes(String(targetType)) || !targetId || targetId.length > 150) {
    throw new AttorneyCaseError('Invalid review target.', 422, 'invalid_target');
  }
  if (!['approved', 'needs_revision', 'comment'].includes(String(status))) {
    throw new AttorneyCaseError('Invalid review status.', 422, 'invalid_status');
  }
  if (note.length > 4000) {
    throw new AttorneyCaseError('Review note must be 4000 characters or fewer.', 422, 'note_too_long');
  }
  if (!note && status === 'comment') {
    throw new AttorneyCaseError('Enter a review note before submitting a comment.', 422, 'note_required');
  }

  const { row, state } = await requireActiveAssignment(db, attorneyId, caseId);
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();
  const reviewId = `rev-${crypto.randomUUID()}`;

  let caseUpdated = false;
  if (targetType === 'claim') {
    const updateClaim = (claims: { id: string; reviewStatus: ReviewStatus; supportStatus: SupportStatus; locked: boolean }[] | undefined) => {
      const claim = claims?.find(c => c.id === targetId);
      if (!claim) return false;
      if (input.claimReviewStatus === 'attorney_reviewed' || input.claimReviewStatus === 'applicant_reviewed' || input.claimReviewStatus === 'unreviewed') {
        claim.reviewStatus = input.claimReviewStatus;
        caseUpdated = true;
      } else if (status === 'approved') {
        claim.reviewStatus = 'attorney_reviewed';
        caseUpdated = true;
      }
      if (input.claimSupportStatus === 'supported' || input.claimSupportStatus === 'needs_review' || input.claimSupportStatus === 'conflicting' || input.claimSupportStatus === 'evidence_missing') {
        claim.supportStatus = input.claimSupportStatus;
        caseUpdated = true;
      } else if (status === 'needs_revision') {
        claim.supportStatus = 'needs_review';
        caseUpdated = true;
      }
      if (typeof input.claimLocked === 'boolean') {
        claim.locked = input.claimLocked;
        caseUpdated = true;
      }
      return true;
    };

    for (const run of Object.values(state.runs || {})) {
      updateClaim(run.result?.claims);
    }
    updateClaim(state.composition?.claims);
  }

  const statements = [
    db.prepare('INSERT INTO attorney_reviews (id, case_id, attorney_id, target_type, target_id, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(reviewId, caseId, attorneyId, String(targetType), targetId, String(status), note || (status === 'approved' ? 'Marked attorney reviewed.' : 'Flagged for revision.'), nowSec),
  ];

  if (caseUpdated) {
    state.revision = row.revision + 1;
    state.updatedAt = nowIso;
    state.activities = [
      { id: `activity-${crypto.randomUUID()}`, title: 'Attorney review recorded', detail: `Reviewed ${String(targetType)} (${status})`, at: nowIso },
      ...(state.activities || []),
    ].slice(0, 50);

    const updated = await db.prepare('UPDATE cases SET revision = ?, state_json = ?, updated_at = ? WHERE owner_id = ? AND case_id = ? AND revision = ?')
      .bind(state.revision, JSON.stringify(state), nowIso, row.owner_id, caseId, row.revision)
      .run();
    if ((updated.meta?.changes ?? 0) !== 1) {
      throw new AttorneyCaseError('The case changed while saving your review. Reload and retry.', 409, 'revision_conflict');
    }
  }

  await db.batch(statements);
  return getAssignedCaseDetail(db, attorneyId, caseId);
}

/** Edit a claim in the petitioner's case draft — strictly gated by state.attorneyDraftAccess === 'edit'. */
export async function editAssignedCaseDraft(
  db: AttorneyCaseDb,
  attorneyId: string,
  attorneyName: string,
  caseId: string,
  input: { target?: unknown; claimId?: unknown; text?: unknown },
) {
  const target = typeof input.target === 'string' ? input.target.trim() : '';
  const claimId = typeof input.claimId === 'string' ? input.claimId.trim() : '';
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!target || !claimId || !text || text.length > 8000) {
    throw new AttorneyCaseError('Target, claimId, and updated draft text (1–8000 chars) are required.', 422, 'invalid_draft_edit');
  }

  const { row, state } = await requireActiveAssignment(db, attorneyId, caseId);
  if (state.attorneyDraftAccess !== 'edit') {
    throw new AttorneyCaseError('Read & comment access only. Ask the petitioner to enable edit access on their Case Draft.', 403, 'draft_edit_forbidden');
  }

  const nowIso = new Date().toISOString();
  const list = target === 'composition'
    ? state.composition?.claims
    : state.runs?.[target]?.result?.claims;
  const claim = list?.find(c => c.id === claimId);
  if (!claim) throw new AttorneyCaseError('Draft paragraph not found.', 404, 'claim_not_found');
  if (claim.locked) throw new AttorneyCaseError('This paragraph is locked. Unlock it before editing.', 409, 'claim_locked');

  claim.history = [
    ...(claim.history || []),
    {
      text: claim.text,
      revision: claim.revision,
      author: `Attorney (${attorneyName})`,
      at: nowIso,
      supportStatus: claim.supportStatus,
      reviewStatus: claim.reviewStatus,
    },
  ];
  claim.text = text;
  claim.revision += 1;
  claim.reviewStatus = 'attorney_reviewed';

  state.revision = row.revision + 1;
  state.updatedAt = nowIso;
  state.activities = [
    { id: `activity-${crypto.randomUUID()}`, title: 'Attorney edited case draft', detail: `${attorneyName} edited ${target} (${claimId})`, at: nowIso },
    ...(state.activities || []),
  ].slice(0, 50);

  const updated = await db.prepare('UPDATE cases SET revision = ?, state_json = ?, updated_at = ? WHERE owner_id = ? AND case_id = ? AND revision = ?')
    .bind(state.revision, JSON.stringify(state), nowIso, row.owner_id, caseId, row.revision)
    .run();
  if ((updated.meta?.changes ?? 0) !== 1) {
    throw new AttorneyCaseError('The case changed while saving your edit. Reload and retry.', 409, 'revision_conflict');
  }
}

export async function readAssignedCaseEvidence(
  db: AttorneyCaseDb,
  store: EvidenceBlobStore | undefined,
  attorneyId: string,
  caseId: string,
  objectId: string,
) {
  const { row, state } = await requireActiveAssignment(db, attorneyId, caseId);
  const doc = state.documents.find(d => !d.sample && (d.objectId === objectId || d.id === objectId));
  if (!doc) throw new AttorneyCaseError('Evidence item not found in this case.', 404, 'evidence_not_found');

  const obj = await db.prepare('SELECT object_key, deleted_at FROM evidence_objects WHERE id = ? AND owner_id = ? AND case_id = ?')
    .bind(doc.objectId || doc.id, row.owner_id, caseId)
    .first<{ object_key: string; deleted_at: string | null }>();
  if (!obj || obj.deleted_at) throw new AttorneyCaseError('This file is no longer available.', 404, 'evidence_not_found');
  if (!store) throw new AttorneyCaseError('Evidence storage is unavailable.', 503, 'storage_unavailable');

  const stored = await store.get(obj.object_key);
  if (!stored) throw new AttorneyCaseError('Stored file bytes are unavailable.', 404, 'evidence_not_found');
  return { doc, body: stored.body, size: stored.size };
}
