import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkspacePage, workspaceHref, criterionParent, evidenceFilterFromSearch } from '../lib/workspace-navigation.ts';

test('workspace destinations normalize legacy links and reject unknown screens', () => {
  assert.equal(normalizeWorkspacePage('overview'), 'dashboard');
  assert.equal(normalizeWorkspacePage('facts'), 'evidence');
  assert.equal(normalizeWorkspacePage('final'), 'review');
  assert.equal(normalizeWorkspacePage('forms'), 'review');
  assert.equal(normalizeWorkspacePage('criterion:C10'), 'criterion:C10');
  for (const value of ['criterion:C11', 'https://example.com', 'javascript:alert(1)', '', null]) assert.equal(normalizeWorkspacePage(value), 'dashboard');
});

test('every page has a reloadable URL and criterion links preserve their origin', () => {
  for (const page of ['profile', 'criteria', 'evidence', 'composition', 'draft', 'review', 'account', 'settings', 'help', 'criterion:C06']) {
    const url = new URL(workspaceHref(page, true, 'criteria'), 'https://harnesslaw.ai');
    assert.equal(normalizeWorkspacePage(url.searchParams.get('view')), page);
    assert.equal(url.searchParams.get('sample'), '1');
    assert.equal(url.pathname, '/workspace');
  }
  assert.equal(workspaceHref('dashboard', false), '/workspace?view=overview');
  assert.equal(criterionParent('?view=criterion%3AC06&from=dashboard'), 'dashboard');
  assert.equal(criterionParent('?view=criterion%3AC06'), 'criteria');
  assert.equal(criterionParent('?from=criterion:C08'), 'criteria');
});

test('legacy worksheet bookmarks resolve to the consolidated review screen', () => {
  assert.equal(workspaceHref('forms', false), '/workspace?view=review');
  assert.equal(workspaceHref('forms', true), '/workspace?sample=1&view=review');
  assert.equal(criterionParent('?from=forms'), 'review');
});

test('scoped evidence links preserve their criterion through reload in personal and sample cases', () => {
  for (const sample of [false, true]) {
    for (const criterion of ['C01', 'C06', 'C10']) {
      const url = new URL(workspaceHref('evidence', sample, null, criterion), 'https://harnesslaw.ai');
      assert.equal(url.searchParams.get('view'), 'evidence');
      assert.equal(url.searchParams.get('criterion'), criterion);
      assert.equal(url.searchParams.get('sample'), sample ? '1' : null);
      assert.equal(evidenceFilterFromSearch(url.search), criterion);
    }
  }
  assert.equal(workspaceHref('facts', false, null, 'C06'), '/workspace?view=evidence&criterion=C06');
  assert.equal(evidenceFilterFromSearch('?view=facts&criterion=C06'), 'C06');
});

test('unscoped and malformed evidence links open all evidence', () => {
  assert.equal(workspaceHref('evidence', false), '/workspace?view=evidence');
  assert.equal(evidenceFilterFromSearch('?view=evidence'), 'all');
  for (const criterion of [undefined, null, '', 'all', 'C00', 'C11', 'C1', 'c01', ' C01', 'C01\n', 'criterion:C01']) {
    assert.equal(workspaceHref('evidence', false, null, criterion), '/workspace?view=evidence');
    const params = new URLSearchParams({ view: 'evidence' });
    if (criterion != null) params.set('criterion', criterion);
    assert.equal(evidenceFilterFromSearch(params.toString()), 'all');
  }
});

test('criterion filters are ignored outside the Evidence library', () => {
  for (const page of ['dashboard', 'profile', 'criteria', 'composition', 'draft', 'review', 'account', 'settings', 'help', 'criterion:C06', 'unknown']) {
    assert.equal(workspaceHref(page, true, 'criteria', 'C01'), workspaceHref(page, true, 'criteria'));
    assert.equal(evidenceFilterFromSearch(new URLSearchParams({ view: page, criterion: 'C01' }).toString()), 'all');
  }
  assert.equal(evidenceFilterFromSearch(''), 'all');
  assert.equal(evidenceFilterFromSearch('?criterion=C01'), 'all');
});
