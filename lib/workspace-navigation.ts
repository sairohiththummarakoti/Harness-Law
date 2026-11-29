const PAGES = new Set(['dashboard', 'profile', 'criteria', 'evidence', 'composition', 'draft', 'review', 'account', 'settings', 'help']);

/** Keep old bookmarks useful while allowing only known workspace destinations. */
export function normalizeWorkspacePage(value?: string | null): string {
  const page = value === 'overview' ? 'dashboard' : value === 'facts' ? 'evidence' : value === 'final' || value === 'forms' ? 'review' : value;
  return page && (PAGES.has(page) || /^criterion:C(?:0[1-9]|10)$/.test(page)) ? page : 'dashboard';
}

export function workspaceHref(page: string, sample: boolean, from?: string | null): string {
  const normalized = normalizeWorkspacePage(page);
  const params = new URLSearchParams();
  if (sample) params.set('sample', '1');
  params.set('view', normalized === 'dashboard' ? 'overview' : normalized);
  if (normalized.startsWith('criterion:') && from) params.set('from', normalizeWorkspacePage(from));
  return `/workspace?${params}`;
}

export function criterionParent(search: string): string {
  const from = normalizeWorkspacePage(new URLSearchParams(search).get('from') ?? 'criteria');
  return from.startsWith('criterion:') || from === 'account' ? 'criteria' : from;
}
