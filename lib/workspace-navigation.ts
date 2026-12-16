const PAGES = new Set(['dashboard', 'profile', 'criteria', 'evidence', 'ask', 'harness', 'composition', 'draft', 'review', 'messages', 'assistant', 'notifications', 'account', 'settings', 'help']);

/** Keep old bookmarks useful while allowing only known workspace destinations. */
export function normalizeWorkspacePage(value?: string | null): string {
  const page = value === 'overview' ? 'dashboard' : value === 'facts' ? 'evidence' : value === 'final' || value === 'forms' ? 'review' : value;
  return page && (PAGES.has(page) || /^criterion:C(?:0[1-9]|10)$/.test(page)) ? page : 'dashboard';
}

function isEvidenceCriterion(value?: string | null): value is string {
  return typeof value === 'string' && value.length === 3 && /^C(?:0[1-9]|10)$/.test(value);
}

export function workspaceHref(page: string, sample: boolean, from?: string | null, evidenceCriterion?: string | null): string {
  const normalized = normalizeWorkspacePage(page);
  const params = new URLSearchParams();
  if (sample) params.set('sample', '1');
  params.set('view', normalized === 'dashboard' ? 'overview' : normalized);
  if (normalized.startsWith('criterion:') && from) params.set('from', normalizeWorkspacePage(from));
  if (normalized === 'evidence' && isEvidenceCriterion(evidenceCriterion)) params.set('criterion', evidenceCriterion);
  return `/workspace?${params}`;
}

export function evidenceFilterFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  const criterion = params.get('criterion');
  return normalizeWorkspacePage(params.get('view')) === 'evidence' && isEvidenceCriterion(criterion) ? criterion : 'all';
}

export function criterionParent(search: string): string {
  const from = normalizeWorkspacePage(new URLSearchParams(search).get('from') ?? 'criteria');
  return from.startsWith('criterion:') || from === 'account' ? 'criteria' : from;
}
