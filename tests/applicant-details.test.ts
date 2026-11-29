import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyApplicantDetails } from '../lib/applicant-details.ts';
import { applyAction, createEmptyCase } from '../lib/model.ts';

test('older worksheet-only answers remain available without replacing current profile data', () => {
  const state = createEmptyCase();
  state.profile.fullName = 'Current applicant';
  state.forms.fullName = 'Previous applicant name';
  state.forms.address = '123 Example Street';
  state.forms.intendedWork = 'Continue medical research';
  const before = structuredClone(state);
  const details = legacyApplicantDetails(state);
  assert.deepEqual(details.map(item => item.key), ['fullName', 'address', 'intendedWork']);
  assert.equal(details[0].currentValue, 'Current applicant');
  assert.equal(details[1].savedValue, '123 Example Street');
  assert.equal(details[2].target, 'professional');
  assert.deepEqual(state, before);
  const recovered = applyAction(state, { type: 'profile', patch: { address: details[1].savedValue, confirmed: false } });
  assert.equal(recovered.profile.address, '123 Example Street');
  assert.equal(legacyApplicantDetails(recovered).some(item => item.key === 'address'), false);
  assert.deepEqual(recovered.forms, state.forms);
});

test('empty or matching worksheet copies do not create another information request', () => {
  const state = createEmptyCase();
  assert.deepEqual(legacyApplicantDetails(state), []);
  state.profile.fullName = 'Applicant';
  state.forms.fullName = ' Applicant ';
  state.forms.address = '   ';
  assert.deepEqual(legacyApplicantDetails(state), []);
});
