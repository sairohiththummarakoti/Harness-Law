import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createEmptyCase, createSampleCase } from '../lib/model.ts';
import { getWorkspaceProgress } from '../lib/workspace-progress.ts';
import { normalizeWorkspacePage } from '../lib/workspace-navigation.ts';

test('first steps follow incomplete work and stop recommending confirmed profile work', () => {
  const state = createEmptyCase();
  assert.deepEqual(getWorkspaceProgress(state).actions.map(action => action.id), ['profile', 'evidence', 'criteria']);
  state.profile.confirmed = true;
  const progress = getWorkspaceProgress(state);
  assert.equal(progress.actions[0].page, 'evidence');
  assert.ok(progress.actions.every(action => action.id !== 'profile'));
  assert.equal(progress.actions.length, 2);
});

test('sample counts separate drafting, human review and current evidence support', () => {
  const state = createSampleCase();
  const progress = getWorkspaceProgress(state);
  assert.deepEqual(progress.counts, { selected: 4, drafted: 4, reviewed: 1, supported: 3 });
  assert.equal(progress.actions[0].page, 'criterion:C04');
  assert.equal(progress.actions[0].id, 'review-C04');
  assert.equal(progress.canCompose, true);
});

test('missing and stale sections identify the exact unfinished destination', () => {
  const state = createSampleCase();
  state.criteria.push('C01');
  state.runs.C06.result!.stale = true;
  const progress = getWorkspaceProgress(state);
  assert.deepEqual(progress.actions.map(action => action.id), ['write-C01', 'update-C06', 'review-C04']);
  assert.equal(progress.counts.drafted, 4);
  assert.equal(progress.counts.supported, 2);
});

test('manual sections are available for composition without claiming evidence support', () => {
  let state = createEmptyCase();
  state.profile.confirmed = true;
  state = applyAction(state, { type: 'toggle_criterion', criterion: 'C08' });
  state = applyAction(state, { type: 'manual_section', criterion: 'C08', text: 'My account of the work I led.' });
  const progress = getWorkspaceProgress(state);
  assert.deepEqual(progress.counts, { selected: 1, drafted: 1, reviewed: 0, supported: 0 });
  assert.equal(progress.canCompose, true);
  assert.ok(progress.actions.some(action => action.id === 'composition'));
  state = applyAction(state, { type: 'compose', criteria: ['C08'] });
  assert.equal(state.composition?.claims.length, 1);
});

test('support requires current confirmed citations and is independent of human review', () => {
  const state = createSampleCase();
  state.criteria = ['C08'];
  state.documents.find(document => document.id === 'src-role')!.version++;
  assert.deepEqual(getWorkspaceProgress(state).counts, { selected: 1, drafted: 1, reviewed: 1, supported: 0 });
  assert.equal(getWorkspaceProgress(state).canCompose, true);
});

test('stale composition is recommended before fact review without a duplicate worksheet step', () => {
  let state = createSampleCase();
  state.criteria = ['C08'];
  state = applyAction(state, { type: 'compose', criteria: ['C08'] });
  state.composition!.selected[0].revision--;
  assert.deepEqual(getWorkspaceProgress(state).actions.map(action => action.id), ['composition', 'facts']);
});

test('completed preparation leads to review even when the retired worksheet is unreviewed', () => {
  let state = createSampleCase();
  state.criteria = ['C08'];
  state.facts.forEach(fact => { fact.status = 'confirmed'; });
  state.forms.reviewed = false;
  state = applyAction(state, { type: 'compose', criteria: ['C08'] });
  const progress = getWorkspaceProgress(state);
  assert.deepEqual(progress.actions.map(action => action.id), ['review']);
  assert.deepEqual(progress.counts, { selected: 1, drafted: 1, reviewed: 1, supported: 1 });
});

test('recommended section actions remain valid workspace destinations', () => {
  const state = createSampleCase();
  state.criteria.push('C01');
  state.runs.C06.result!.stale = true;
  for (const action of getWorkspaceProgress(state).actions) {
    assert.equal(normalizeWorkspacePage(action.page), action.page);
  }
  assert.deepEqual(getWorkspaceProgress(state).actions.map(action => action.page), ['criterion:C01', 'criterion:C06', 'criterion:C04']);
});
