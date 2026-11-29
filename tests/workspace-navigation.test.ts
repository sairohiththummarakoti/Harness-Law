import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkspacePage, workspaceHref, criterionParent } from '../lib/workspace-navigation.ts';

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
