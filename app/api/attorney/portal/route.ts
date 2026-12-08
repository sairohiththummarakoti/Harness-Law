import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAttorneyAccess } from '@/lib/attorney/access';
import { AttorneyCaseError, editAssignedCaseDraft } from '@/lib/attorney/cases';
import {
  addAttorneyTaskComment,
  addEvidenceAnnotation,
  createAttorneyTask,
  deleteEvidenceAnnotation,
  getAttorneyPortalData,
  saveCriterionAssessment,
  saveEvidenceReview,
  saveFinalMeritsAssessment,
  savePetitionDraft,
  sendAttorneyClientMessage,
  toggleAttorneyTask,
  type TaskStatus,
} from '@/lib/attorney/portal';
import { authJson, isSameOrigin } from '@/lib/auth/runtime';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

async function requireAttorney(request: Request, write = false) {
  const user = await getAppUser();
  if (!user) return { error: authJson({ error: 'Sign in to open the attorney portal.' }, 401) };
  if (!matchesExpectedAccount(request, user.userId)) return { error: authJson({ error: 'Session changed. Reload this page.' }, 401) };
  if (write && !isSameOrigin(request)) return { error: authJson({ error: 'Invalid request origin.' }, 403) };
  if (!env.DB) return { error: authJson({ error: 'Attorney storage is unavailable.' }, 503) };
  const access = await getAttorneyAccess(env.DB, user);
  if (!access) return { error: authJson({ error: 'Active attorney access is required.' }, 403) };
  return { access, db: env.DB };
}

export async function GET(request: Request) {
  const guard = await requireAttorney(request, false);
  if (guard.error) return guard.error;
  try {
    return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
  } catch {
    return authJson({ error: 'Attorney portal data could not be loaded.' }, 503);
  }
}

export async function POST(request: Request) {
  const guard = await requireAttorney(request, true);
  if (guard.error) return guard.error;
  try {
    const body = await request.json() as Record<string, unknown>;
    if (body.action === 'create_task') {
      await createAttorneyTask(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId), 201);
    }
    if (body.action === 'toggle_task') {
      const taskId = typeof body.taskId === 'string' ? body.taskId : '';
      const rawStatus = String(body.status || 'pending');
      const status: TaskStatus = ['pending', 'in_progress', 'blocked', 'completed'].includes(rawStatus)
        ? (rawStatus as TaskStatus)
        : 'pending';
      await toggleAttorneyTask(guard.db, guard.access.attorneyId, taskId, status);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    if (body.action === 'add_task_comment') {
      const taskId = typeof body.taskId === 'string' ? body.taskId : '';
      const text = typeof body.body === 'string' ? body.body : '';
      await addAttorneyTaskComment(guard.db, guard.access.attorneyId, guard.access.name, taskId, text);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId), 201);
    }
    if (body.action === 'save_criterion_assessment') {
      await saveCriterionAssessment(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    if (body.action === 'save_final_merits') {
      await saveFinalMeritsAssessment(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    if (body.action === 'save_petition_draft') {
      await savePetitionDraft(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId), 201);
    }
    if (body.action === 'edit_applicant_draft') {
      const caseId = typeof body.caseId === 'string' ? body.caseId : '';
      await editAssignedCaseDraft(guard.db, guard.access.attorneyId, guard.access.name, caseId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    if (body.action === 'send_message') {
      const caseId = typeof body.caseId === 'string' ? body.caseId : '';
      const text = typeof body.body === 'string' ? body.body : '';
      await sendAttorneyClientMessage(guard.db, guard.access, caseId, text);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId), 201);
    }
    if (body.action === 'save_evidence_review') {
      await saveEvidenceReview(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    if (body.action === 'add_annotation') {
      await addEvidenceAnnotation(guard.db, guard.access.attorneyId, body);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId), 201);
    }
    if (body.action === 'delete_annotation') {
      const annotationId = typeof body.annotationId === 'string' ? body.annotationId : '';
      await deleteEvidenceAnnotation(guard.db, guard.access.attorneyId, annotationId);
      return authJson(await getAttorneyPortalData(guard.db, guard.access.attorneyId));
    }
    return authJson({ error: 'Unsupported action.' }, 400);
  } catch (err) {
    if (err instanceof AttorneyCaseError) return authJson({ error: err.message, code: err.code }, err.status);
    return authJson({ error: 'Could not update attorney portal.' }, 500);
  }
}
