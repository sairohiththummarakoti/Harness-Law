import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAction, createEmptyCase, createSampleCase } from '../lib/model.ts';
import { applyIntakeStep, currentIntakeAnswers, currentIntakeStep, getIntakeSteps, hasCompletedRequiredIntake, intakeStepError } from '../lib/intake.ts';
import { fieldCategories, VISA_OPTIONS } from '../lib/intake-catalog.ts';
import { caseSchema } from '../lib/validation.ts';
import { getAccountFlow } from '../lib/intake-entry.ts';
import { CORE_ANSWERS, coreCase, flowFixture } from './helpers/account-flow-fixture.ts';

test('four required intake steps save personal details and field without professional background', () => {
  let state = createEmptyCase();
  state.documents = [{ ...createSampleCase().documents[0], sample: false }];
  state.criteria = ['C04'];
  const before = structuredClone(state);
  const input = { ...CORE_ANSWERS, preferredName: 'Alex', priorNames: 'Alex Previous' };
  assert.deepEqual(getIntakeSteps(), ['profile', 'countries', 'address', 'field']);
  for (const step of getIntakeSteps()) {
    state = applyIntakeStep(state, step, input);
    assert.ok(caseSchema.safeParse(state).success, `valid saved ${step}`);
    assert.equal(hasCompletedRequiredIntake(state), step === 'field');
    state = JSON.parse(JSON.stringify(state));
  }
  assert.equal(state.intake!.version, 2);
  assert.ok(state.intake!.completedAt);
  assert.equal(state.profile.email, input.email);
  assert.equal(state.profile.preferredName, input.preferredName);
  assert.equal(state.profile.address, input.address);
  assert.equal(state.profile.country, 'United States');
  assert.equal(state.profile.priorNames, input.priorNames);
  for (const key of ['role', 'organization', 'timeline', 'achievements', 'intendedWork'] as const) {
    assert.equal(state.professional[key], before.professional[key], `${key} is not collected`);
  }
  assert.equal(state.professional.field, input.field);
  assert.deepEqual(state.documents, before.documents);
  assert.deepEqual(state.criteria, before.criteria);
});

test('required step validation blocks skip attempts and forged completion', () => {
  const blank = createEmptyCase();
  for (const step of ['countries', 'address', 'field'] as const) assert.throws(() => applyIntakeStep(blank, step, CORE_ANSWERS), /earlier/);
  const invalids = [
    ['profile', 'email'], ['profile', 'phone'],
    ['countries', 'birthCountry'], ['countries', 'residenceCountry'], ['address', 'address'], ['field', 'fieldCategory'], ['field', 'field'],
  ] as const;
  for (const [step, key] of invalids) assert.ok(intakeStepError({ ...CORE_ANSWERS, [key]: '' }, step), `${key} required`);
  const invalid = coreCase(); invalid.intake!.answers.address = '';
  assert.equal(caseSchema.safeParse(invalid).success, false);
  invalid.intake!.answers.address = CORE_ANSWERS.address; invalid.intake!.step = 'countries';
  assert.equal(caseSchema.safeParse(invalid).success, false);
  assert.throws(() => applyIntakeStep(createSampleCase(), 'profile', CORE_ANSWERS), /personal intake/);
});

test('intake completes with no professional background and preserves previously saved answers', () => {
  const input = { ...CORE_ANSWERS, role: '', organization: '', timeline: '', achievements: '', intendedWork: '' };
  let empty = createEmptyCase();
  for (const step of getIntakeSteps()) empty = applyIntakeStep(empty, step, input);
  assert.equal(hasCompletedRequiredIntake(empty), true);
  assert.ok(caseSchema.safeParse(empty).success);

  let existing = applyAction(coreCase(), { type: 'professional', patch: {
    role: 'Saved role', organization: 'Saved organization', timeline: 'Saved timeline',
    achievements: 'Saved achievements', intendedWork: 'Saved intended work',
  } });
  const professional = structuredClone(existing.professional);
  for (const step of getIntakeSteps()) existing = applyIntakeStep(existing, step, input);
  assert.deepEqual(existing.professional, professional);
  assert.equal(hasCompletedRequiredIntake(existing), true);
});

test('visa choices are only EB-1A and O-1 with appropriate USCIS field categories', () => {
  assert.deepEqual(VISA_OPTIONS.map(option => option.id), ['eb1a', 'o1']);
  assert.deepEqual(fieldCategories('eb1a').map(category => category.id), ['sciences', 'arts', 'education', 'business', 'athletics']);
  assert.ok(fieldCategories('o1').some(category => category.id === 'film-tv'));
  assert.ok(intakeStepError({ ...CORE_ANSWERS, visaType: 'e1' }, 'profile'));
  assert.ok(intakeStepError({ ...CORE_ANSWERS, fieldCategory: 'film-tv' }, 'field'));
  assert.equal(intakeStepError({ ...CORE_ANSWERS, visaType: 'o1', fieldCategory: 'film-tv' }, 'field'), null);
  const state = coreCase(); state.intake!.answers.visaType = 'h1b';
  assert.equal(caseSchema.safeParse(state).success, false);
});

test('legacy data prefills the new flow without erasing older saved fields', () => {
  let legacy = createEmptyCase();
  const input = { ...CORE_ANSWERS, fieldCategory: undefined };
  for (const step of ['basics', 'visa', 'birth', 'citizenships'] as const) legacy = applyIntakeStep(legacy, step, input);
  legacy = applyAction(legacy, { type: 'profile', patch: { address: 'Existing mailing address', email: 'existing@example.test', country: 'Canada', priorNames: 'Former Name' } });
  const displayed = currentIntakeAnswers(legacy);
  assert.equal(currentIntakeStep(legacy), 'profile');
  assert.equal(displayed.residenceCountry, 'CA');
  assert.equal(displayed.address, 'Existing mailing address');
  assert.equal(displayed.priorNames, 'Former Name');
  const migrated = applyIntakeStep(legacy, 'profile', { ...displayed, ...CORE_ANSWERS });
  assert.equal(migrated.intake!.version, 2);
  assert.deepEqual(migrated.intake!.answers.citizenships, legacy.intake!.answers.citizenships);
});

test('old partially completed intake cannot bypass the four required steps', async t => {
  const f = flowFixture(); t.after(() => f.sqlite.close());
  await getAccountFlow(f.db, 'new');
  let state = createEmptyCase();
  for (const step of ['basics', 'visa', 'birth', 'citizenships'] as const) state = applyIntakeStep(state, step, { ...CORE_ANSWERS, fieldCategory: undefined });
  f.saveCase('new', state);
  f.sqlite.prepare('UPDATE account_intake_entries SET core_completed_at=? WHERE owner_id=?').run('2026-11-26T12:00:00.000Z', 'new');
  assert.equal(await getAccountFlow(f.db, 'new'), 'intake');
});

test('reopening intake repeats four steps then evidence and keeps completion history', () => {
  let state = coreCase();
  const completedAt = state.intake!.firstCompletedAt;
  state = applyAction(state, { type: 'profile', patch: { fullName: 'Updated name' } });
  state = applyAction(state, { type: 'professional', patch: { role: 'Updated role' } });
  const displayed = currentIntakeAnswers(state);
  assert.equal(displayed.fullName, 'Updated name');
  assert.equal(displayed.role, 'Updated role');
  for (const step of getIntakeSteps()) {
    state = applyIntakeStep(state, step, displayed);
    assert.ok(caseSchema.safeParse(state).success);
    assert.equal(state.intake!.firstCompletedAt, completedAt);
  }
  assert.ok(state.intake!.completedAt);
  assert.equal(state.profile.fullName, 'Updated name');
});

test('editing one step cannot overwrite newer shared fields from other steps', () => {
  let state = coreCase();
  const stale = currentIntakeAnswers(state);
  state = applyAction(state, { type: 'profile', patch: { address: 'New address', country: 'Canada' } });
  state = applyIntakeStep(state, 'profile', { ...stale, fullName: 'Edited name' });
  assert.equal(state.profile.address, 'New address');
  assert.equal(state.profile.country, 'Canada');
  assert.equal(state.intake!.answers.residenceCountry, 'CA');
  assert.equal(state.profile.fullName, 'Edited name');
});
