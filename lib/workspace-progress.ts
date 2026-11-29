import { CRITERIA, type CaseState, type CriterionResult } from './model.ts';

export interface WorkspaceAction {
  id: string;
  title: string;
  description: string;
  label: string;
  page: string;
}

const titleFor = (criterion: string) => CRITERIA.find(item => item.id === criterion)?.shortTitle ?? 'case';
const hasText = (result: CriterionResult | null | undefined) => !!result?.claims.some(claim => claim.text.trim());

/** Preparation signals describe the current record; they never assess eligibility. */
export function getWorkspaceProgress(state: CaseState) {
  const criteria = [...new Set(state.criteria)].filter(id => CRITERIA.some(item => item.id === id));
  const current = (id: string) => {
    const run = state.runs[id];
    return run?.status === 'succeeded' && !run.result?.stale && hasText(run.result) ? run.result : null;
  };
  const reviewed = (id: string) => {
    const result = current(id);
    return !!result && result.claims.every(claim => claim.reviewStatus !== 'unreviewed');
  };
  const supported = (id: string) => {
    const result = current(id);
    return !!result && result.claims.every(claim => claim.supportStatus === 'supported' && claim.citations.length > 0 && claim.citations.every(citation =>
      result.sourceVersions.some(source => source.id === citation.sourceId && source.version === citation.sourceVersion) &&
      state.documents.some(document => document.id === citation.sourceId && document.version === citation.sourceVersion && document.status === 'ready' &&
        document.associations.some(association => association.criterion === id && association.status === 'confirmed'))
    ));
  };
  const counts = {
    selected: criteria.length,
    drafted: criteria.filter(id => hasText(state.runs[id]?.result)).length,
    reviewed: criteria.filter(reviewed).length,
    supported: criteria.filter(supported).length,
  };
  const canCompose = criteria.some(id => !!current(id));
  const actions: WorkspaceAction[] = [];
  if (!state.profile.confirmed) actions.push({ id: 'profile', title: 'Confirm your profile', description: 'Review your personal details and confirm they are accurate.', label: 'Review profile', page: 'profile' });
  if (!state.documents.length) actions.push({ id: 'evidence', title: 'Add your first evidence file', description: 'Upload a document or connect a source to begin organizing your evidence.', label: 'Add evidence', page: 'evidence' });
  if (!criteria.length) actions.push({ id: 'criteria', title: 'Choose your first criterion', description: 'Explore the EB-1A criteria and select the areas that match your achievements.', label: 'Explore criteria', page: 'criteria' });

  const missing = criteria.find(id => !hasText(state.runs[id]?.result));
  if (missing) actions.push({ id: `write-${missing}`, title: `Write your ${titleFor(missing)} section`, description: 'Prepare your account of this achievement. You can add evidence and review it as you go.', label: 'Write section', page: `criterion:${missing}` });
  const stale = criteria.find(id => hasText(state.runs[id]?.result) && !current(id));
  if (stale) actions.push({ id: `update-${stale}`, title: `Update your ${titleFor(stale)} section`, description: 'This section or its sources changed. Update its current revision before adding it to your draft.', label: 'Update section', page: `criterion:${stale}` });
  const needsReview = criteria.find(id => !!current(id) && !reviewed(id));
  if (needsReview) actions.push({ id: `review-${needsReview}`, title: `Review your ${titleFor(needsReview)} section`, description: 'Read the current text and record your review. Evidence support is tracked separately.', label: 'Review section', page: `criterion:${needsReview}` });

  const composition = state.composition;
  const compositionStale = !!composition && (composition.stale || composition.selected.some(selection => {
    const result = current(selection.criterion);
    return !criteria.includes(selection.criterion) || !result || result.id !== selection.resultId || result.revision !== selection.revision;
  }));
  if (canCompose && (!composition || compositionStale)) actions.push({ id: 'composition', title: composition ? 'Update your case draft' : 'Assemble your case draft', description: 'Choose the sections to include. Unreviewed or unsupported sections can be included with their status visible.', label: 'Choose sections', page: 'composition' });
  if (state.facts.some(fact => fact.status === 'unresolved' || fact.status === 'issue')) actions.push({ id: 'facts', title: 'Resolve outstanding facts', description: 'Compare the flagged information with its original evidence.', label: 'Review evidence', page: 'evidence' });
  if (!state.forms.reviewed) actions.push({ id: 'forms', title: 'Review your applicant worksheet', description: 'Check the information collected for your application worksheet.', label: 'Review worksheet', page: 'forms' });
  if (!actions.length) actions.push({ id: 'review', title: 'Review and download your draft', description: 'See your preparation summary, any evidence gaps, and your current working draft.', label: 'Review & download', page: 'review' });

  return { actions: actions.slice(0, 3), counts, canCompose };
}
