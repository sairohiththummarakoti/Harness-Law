import { applyAction, CRITERIA, type CaseState } from './model.ts';
import { VISA_IDS, LEGACY_VISA_IDS, fieldCategories, type VisaType } from './intake-catalog.ts';
import { COUNTRIES, countryName, isBirthCountryCode, isCitizenshipCode } from './countries.ts';

export type CurrentIntakeStep = 'profile' | 'countries' | 'address' | 'field';
export type IntakeStep = CurrentIntakeStep | 'basics' | 'visa' | 'birth' | 'citizenships' | 'background' | 'criteria' | 'review';
export interface IntakeAnswers {
  preferredName?: string; email?: string; residenceCountry?: string; address?: string; priorNames?: string;
  organization?: string; timeline?: string; achievements?: string; intendedWork?: string; fieldCategory?: string;
  fullName: string; phone: string; helpFor: 'myself' | 'employees' | '';
  visaType: VisaType | ''; birthCountry: string; birthCountryOther: string; citizenships: string[];
  field: string; role: string; criteria: string[]; criteriaUnsure: boolean;
  majorAward: 'yes' | 'no' | 'unsure' | ''; notes: string;
}
export interface CaseIntake { version: 1 | 2; step: IntakeStep; answers: IntakeAnswers; completedAt?: string; firstCompletedAt?: string; criteriaInitializedAt?: string }

export const REQUIRED_INTAKE_STEPS: readonly CurrentIntakeStep[] = ['profile', 'countries', 'address', 'field'];
const LEGACY_REQUIRED_STEPS: readonly IntakeStep[] = ['basics', 'visa', 'birth', 'citizenships'];

/** All four steps are required for version-2 intake; version-1 reads retain their historical validation. */
export function requiredIntakeError(answers: IntakeAnswers, version = answers.fieldCategory === undefined ? 1 : 2): string | null {
  for (const step of version === 2 ? REQUIRED_INTAKE_STEPS : LEGACY_REQUIRED_STEPS) {
    const error = intakeStepError(answers, step);
    if (error) return error;
  }
  return null;
}

export function hasCompletedRequiredIntake(state: Pick<CaseState, 'intake'>): boolean {
  if (!state.intake) return false;
  return state.intake.version === 2
    ? !!state.intake.completedAt && state.intake.step === 'field' && !requiredIntakeError(state.intake.answers, 2)
    : ['background', 'criteria', 'review'].includes(state.intake.step) && !requiredIntakeError(state.intake.answers, 1);
}

export const INTAKE_STEP_FIELDS: Record<IntakeStep, readonly (keyof IntakeAnswers)[]> = {
  profile: ['fullName', 'preferredName', 'email', 'phone', 'priorNames', 'helpFor', 'visaType', 'role', 'organization', 'timeline', 'achievements', 'intendedWork'],
  countries: ['birthCountry', 'birthCountryOther', 'residenceCountry', 'citizenships'],
  address: ['address'], field: ['fieldCategory', 'field'],
  basics: ['fullName', 'phone', 'helpFor'], visa: ['visaType'], birth: ['birthCountry', 'birthCountryOther'],
  citizenships: ['citizenships'], background: ['field', 'role'],
  criteria: ['criteria', 'criteriaUnsure', 'majorAward'], review: ['notes'],
};

export function getLegacyIntakeSteps(visaType: IntakeAnswers['visaType']): IntakeStep[] {
  const steps: IntakeStep[] = ['basics', 'visa', 'birth', 'citizenships', 'background'];
  if (visaType === 'eb1a') steps.push('criteria');
  return [...steps, 'review'];
}

export function intakeAnswersFromCase(state: CaseState, initialName = ''): IntakeAnswers {
  if (state.intake) return structuredClone(state.intake.answers);
  return {
    fullName: state.profile.fullName || initialName, phone: state.profile.phone, helpFor: '', visaType: '',
    birthCountry: '', birthCountryOther: '', citizenships: [],
    field: state.professional.field, role: state.professional.role,
    criteria: [], criteriaUnsure: false, majorAward: '', notes: '',
  };
}

/** Display current shared details without changing the stored merge baseline. */
export function intakeAnswersForDisplay(state: CaseState, initialName = ''): IntakeAnswers {
  const answers = intakeAnswersFromCase(state, initialName);
  if (!hasCompletedRequiredIntake(state) && !state.intake?.firstCompletedAt && !state.intake?.completedAt) return answers;
  return { ...answers, fullName: state.profile.fullName || answers.fullName, phone: state.profile.phone,
    field: state.professional.field || answers.field, role: state.professional.role || answers.role };
}

/** Merge only the displayed question; another tab's other answers stay authoritative. */
export function mergeIntakeStepAnswers(current: IntakeAnswers, saved: IntakeAnswers, step: IntakeStep): IntakeAnswers {
  const next = structuredClone(current);
  for (const key of INTAKE_STEP_FIELDS[step]) {
    // Every assignment retains the key's existing type; the indexed union is only for iteration.
    Object.assign(next, { [key]: structuredClone(saved[key]) });
  }
  if (step === 'visa' && next.visaType !== 'eb1a') {
    next.criteria = []; next.criteriaUnsure = false; next.majorAward = '';
  }
  if (step === 'birth' && next.birthCountry !== 'OTHER') next.birthCountryOther = '';
  return next;
}

function required(value: string, label: string, max = 500): string | null {
  if (!value.trim()) return `Enter ${label} to continue.`;
  if (value.length > max) return `Keep ${label} to ${max} characters or fewer.`;
  return null;
}

/** Used by both UI transitions and persistence validation; these are intake checks, not legal findings. */
export function intakeStepError(answers: IntakeAnswers, step: IntakeStep): string | null {
  switch (step) {
    case 'profile': return profileStepError(answers);
    case 'countries': return intakeStepError(answers, 'birth') || (!COUNTRIES.some(country => country.code === answers.residenceCountry) ? 'Choose your country of residence.' : null) || intakeStepError(answers, 'citizenships');
    case 'address': return required(answers.address ?? '', 'your mailing address', 50000);
    case 'field': return !fieldCategories(answers.visaType).some(category => category.id === answers.fieldCategory) ? 'Choose the USCIS category that best matches your field.' : required(answers.field, 'your specific field of expertise');
    case 'basics':
      return required(answers.fullName, 'your full name')
        || (answers.phone.length > 100 ? 'Keep your phone number to 100 characters or fewer.' : null)
        || (!['myself', 'employees'].includes(answers.helpFor) ? 'Choose who needs immigration help.' : null);
    case 'visa': return LEGACY_VISA_IDS.includes(answers.visaType as VisaType) ? null : 'Choose a visa or immigration process to continue.';
    case 'birth':
      return !isBirthCountryCode(answers.birthCountry) ? 'Choose your country of birth.'
        : answers.birthCountry === 'OTHER' ? required(answers.birthCountryOther, 'your country or territory of birth', 200) : null;
    case 'citizenships':
      if (!answers.citizenships.length) return 'Select your citizenship or choose stateless / no citizenship.';
      if (answers.citizenships.length > 20) return 'Select up to 20 citizenships.';
      if (answers.citizenships.some(code => !isCitizenshipCode(code))) return 'Choose citizenships from the list.';
      if (new Set(answers.citizenships).size !== answers.citizenships.length) return 'Each citizenship can be selected only once.';
      if (answers.citizenships.includes('STATELESS') && answers.citizenships.length > 1) return 'Choose either citizenships or stateless / no citizenship.';
      return null;
    case 'background': return required(answers.field, 'your professional field') || required(answers.role, 'your current or most recent role');
    case 'criteria':
      if (answers.visaType !== 'eb1a') return 'The EB-1A experience question is only used for EB-1A intake.';
      if (!['yes', 'no', 'unsure'].includes(answers.majorAward)) return 'Answer the major internationally recognized award question.';
      if (answers.criteria.length > 10 || answers.criteria.some(id => !CRITERIA.some(criterion => criterion.id === id))) return 'Choose criteria from the list.';
      if (new Set(answers.criteria).size !== answers.criteria.length) return 'Each criterion can be selected only once.';
      if (answers.criteriaUnsure && answers.criteria.length > 0) return 'Select the criteria you want to explore, or choose that you are not sure yet.';
      if (!answers.criteria.length && !answers.criteriaUnsure && answers.majorAward !== 'yes') return 'Select criteria you want to explore, or choose that you are not sure yet.';
      return null;
    case 'review': return answers.notes.length <= 3000 ? null : 'Keep your notes to 3000 characters or fewer.';
  }
}

export function intakeCompletionError(answers: IntakeAnswers, version = answers.fieldCategory === undefined ? 1 : 2): string | null {
  for (const step of version === 2 ? getIntakeSteps(answers.visaType) : getLegacyIntakeSteps(answers.visaType)) {
    const error = intakeStepError(answers, step);
    if (error) return error;
  }
  return null;
}

/** A finished intake stays finished historically even while a later edit needs another answer. */
function firstCompletion(state: CaseState): string | undefined {
  return state.intake?.firstCompletedAt ?? state.intake?.completedAt;
}

function syncIntakeFields(state: CaseState, merged: IntakeAnswers, editedFields?: readonly (keyof IntakeAnswers)[]): CaseState {
  let next = structuredClone(state);
  const sync = (key: keyof IntakeAnswers) => !editedFields || editedFields.includes(key);
  const profilePatch: Partial<CaseState['profile']> = {};
  if (sync('fullName') && merged.fullName !== next.profile.fullName) profilePatch.fullName = merged.fullName;
  if (sync('phone') && merged.phone !== next.profile.phone) profilePatch.phone = merged.phone;
  if (Object.keys(profilePatch).length) next = applyAction(next, { type: 'profile', patch: { ...profilePatch, confirmed: false } });
  const professionalPatch: Partial<CaseState['professional']> = {};
  if (sync('field') && merged.field !== next.professional.field) professionalPatch.field = merged.field;
  if (sync('role') && merged.role !== next.professional.role) professionalPatch.role = merged.role;
  if (Object.keys(professionalPatch).length) next = applyAction(next, { type: 'professional', patch: professionalPatch });
  return next;
}

/** Intake can initialize the workspace once; later Guide choices stay authoritative. */
function initializeIntakeCriteria(state: CaseState, merged: IntakeAnswers): { state: CaseState; initializedAt?: string } {
  const initializedAt = state.intake?.criteriaInitializedAt;
  if (merged.visaType !== 'eb1a' || firstCompletion(state) || initializedAt) return { state, initializedAt };
  let next = state;
  if (!next.criteria.length) {
    for (const criterion of merged.criteria) next = applyAction(next, { type: 'toggle_criterion', criterion });
  }
  return { state: next, initializedAt: next.intake?.criteriaInitializedAt ?? new Date().toISOString() };
}

function finishIntake(state: CaseState, merged: IntakeAnswers, editedFields?: readonly (keyof IntakeAnswers)[]): CaseState {
  // Final review must not roll current profile edits back to an older intake snapshot.
  if (!editedFields) {
    const current = intakeAnswersForDisplay(state);
    merged = { ...merged, fullName: current.fullName, phone: current.phone, field: current.field, role: current.role };
  }
  const initialized = initializeIntakeCriteria(syncIntakeFields(state, merged, editedFields), merged);
  const next = initialized.state;
  const firstCompletedAt = firstCompletion(state);
  const completedAt = new Date().toISOString();
  next.intake = { version: 1, step: 'review', answers: structuredClone(merged), completedAt, firstCompletedAt: firstCompletedAt ?? completedAt, ...(initialized.initializedAt ? { criteriaInitializedAt: initialized.initializedAt } : {}) };
  next.updatedAt = completedAt;
  return next;
}

/** The caller saves this result against the revision it loaded. Never overwrites unrelated case content. */
export function applyIntakeStep(state: CaseState, step: IntakeStep, answers: IntakeAnswers): CaseState {
  if (isCurrentIntakeStep(step)) return applyCurrentIntakeStep(state, step, answers);
  if (state.mode === 'sample') throw new Error('Sign in to save a personal intake.');
  const current = intakeAnswersFromCase(state);
  const previousSteps = getLegacyIntakeSteps(current.visaType);
  const currentStep = state.intake?.step ?? 'basics';
  const stepIndex = previousSteps.indexOf(step);
  if (stepIndex < 0 || stepIndex > previousSteps.indexOf(currentStep)) throw new Error('Complete the earlier intake questions first.');
  const merged = mergeIntakeStepAnswers(current, answers, step);
  for (const key of INTAKE_STEP_FIELDS[step]) {
    if (typeof merged[key] === 'string') Object.assign(merged, { [key]: (merged[key] as string).trim() });
  }
  const error = step === 'review' ? intakeCompletionError(merged) : intakeStepError(merged, step);
  if (error) throw new Error(error);
  const steps = getLegacyIntakeSteps(merged.visaType);
  const nextStep = steps[Math.min(steps.indexOf(step) + 1, steps.length - 1)];
  if (step === 'review') return finishIntake(state, merged);
  // Make the required introduction usable in the workspace even when the
  // optional professional questions are deferred. Never overwrite newer work
  // with old optional answers while synchronizing these first four questions.
  let next = step === 'citizenships' && !hasCompletedRequiredIntake(state)
    ? syncIntakeFields(state, merged, ['fullName', 'phone'])
    // Save this optional answer into the workspace immediately, even if the
    // remaining questions are deferred. Replaying an unchanged intake answer
    // must not replace a more recent edit made in the professional profile.
    : step === 'basics' && (hasCompletedRequiredIntake(state) || !!firstCompletion(state))
      ? syncIntakeFields(state, merged, (['fullName', 'phone'] as const).filter(key => current[key] !== merged[key]))
    : step === 'background'
      ? syncIntakeFields(state, merged, (['field', 'role'] as const).filter(key => current[key] !== merged[key]))
    : structuredClone(state);
  const initialized = step === 'criteria' ? initializeIntakeCriteria(next, merged) : { state: next, initializedAt: state.intake?.criteriaInitializedAt };
  next = initialized.state;
  const firstCompletedAt = firstCompletion(state);
  next.intake = { version: 1, step: nextStep, answers: merged, ...(firstCompletedAt ? { firstCompletedAt } : {}), ...(initialized.initializedAt ? { criteriaInitializedAt: initialized.initializedAt } : {}) };
  next.updatedAt = new Date().toISOString();
  return next;
}

/** Save a correction after the required introduction without replaying valid questions. */
export function applyIntakeEdit(state: CaseState, step: IntakeStep, answers: IntakeAnswers): CaseState {
  if (isCurrentIntakeStep(step)) return applyCurrentIntakeStep(state, step, answers);
  if (!firstCompletion(state) && !hasCompletedRequiredIntake(state)) throw new Error('Complete your first intake before editing saved answers.');
  const current = intakeAnswersFromCase(state);
  const next = applyIntakeStep(state, step, answers);
  const merged = next.intake!.answers;
  const changedFields = INTAKE_STEP_FIELDS[step].filter(key => JSON.stringify(current[key]) !== JSON.stringify(merged[key]));
  const invalidStep = getLegacyIntakeSteps(merged.visaType).find(item => intakeStepError(merged, item));
  if (invalidStep) {
    const saved = syncIntakeFields(next, merged, changedFields);
    saved.intake = { version: 1, step: invalidStep, answers: merged, firstCompletedAt: firstCompletion(state), ...(next.intake?.criteriaInitializedAt ? { criteriaInitializedAt: next.intake.criteriaInitializedAt } : {}) };
    return saved;
  }
  // Use the original state so an unrelated correction cannot overwrite newer
  // profile edits with older answers from the intake summary.
  return finishIntake(state, merged, changedFields);
}
export function isCurrentIntakeStep(step: IntakeStep): step is CurrentIntakeStep {
  return (REQUIRED_INTAKE_STEPS as readonly IntakeStep[]).includes(step);
}
export function getIntakeSteps(_visaType?: IntakeAnswers['visaType']): CurrentIntakeStep[] {
  return [...REQUIRED_INTAKE_STEPS];
}
function profileStepError(answers: IntakeAnswers): string | null {
  return required(answers.fullName, 'your full legal name')
    || required(answers.email ?? '', 'your contact email')
    || (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answers.email ?? '') ? 'Enter a valid contact email address.' : null)
    || required(answers.phone, 'your phone number', 100)
    || (!['myself', 'employees'].includes(answers.helpFor) ? 'Choose who needs immigration help.' : null)
    || (!(VISA_IDS as readonly string[]).includes(answers.visaType) ? 'Choose EB-1A or O-1 to continue.' : null)
    || required(answers.role, 'your current or most recent role')
    || required(answers.organization ?? '', 'your organization, or Independent if applicable')
    || required(answers.timeline ?? '', 'your employment and research timeline', 50000)
    || required(answers.achievements ?? '', 'your key accomplishments', 50000)
    || required(answers.intendedWork ?? '', 'your intended work in the United States', 50000);
}
/** Prefill from the existing profile; entering intake never discards a legacy answer. */
export function currentIntakeAnswers(state: CaseState, initialName = '', initialEmail = ''): IntakeAnswers {
  const original = intakeAnswersForDisplay(state, initialName);
  const residence = COUNTRIES.find(country => country.code === state.profile.country || country.name === state.profile.country)?.code ?? '';
  const current = state.intake?.version === 2;
  return {
    ...original,
    fullName: current ? state.profile.fullName : state.profile.fullName || original.fullName || initialName,
    phone: current ? state.profile.phone : state.profile.phone || original.phone,
    preferredName: current ? state.profile.preferredName : state.profile.preferredName || original.preferredName || '',
    email: current ? state.profile.email : state.profile.email || original.email || initialEmail,
    residenceCountry: current ? residence : residence || original.residenceCountry || '',
    address: current ? state.profile.address : state.profile.address || original.address || '',
    priorNames: current ? state.profile.priorNames : state.profile.priorNames || original.priorNames || '',
    role: current ? state.professional.role : state.professional.role || original.role,
    organization: current ? state.professional.organization : state.professional.organization || original.organization || '',
    timeline: current ? state.professional.timeline : state.professional.timeline || original.timeline || '',
    achievements: current ? state.professional.achievements : state.professional.achievements || original.achievements || '',
    intendedWork: current ? state.professional.intendedWork : state.professional.intendedWork || original.intendedWork || '',
    field: current ? state.professional.field : state.professional.field || original.field,
    fieldCategory: current ? original.fieldCategory ?? '' : '',
  };
}
export function currentIntakeStep(state: CaseState): CurrentIntakeStep {
  if (state.intake?.version === 2 && isCurrentIntakeStep(state.intake.step)) return state.intake.step;
  return 'profile';
}
function syncCurrentIntake(state: CaseState, answers: IntakeAnswers, fields: readonly (keyof IntakeAnswers)[]): CaseState {
  let next = structuredClone(state);
  const profile: Partial<CaseState['profile']> = {};
  const professional: Partial<CaseState['professional']> = {};
  for (const key of ['fullName', 'preferredName', 'email', 'phone', 'address', 'priorNames'] as const) {
    if (fields.includes(key) && next.profile[key] !== answers[key]) profile[key] = answers[key] ?? '';
  }
  if (fields.includes('residenceCountry') && next.profile.country !== countryName(answers.residenceCountry ?? '')) profile.country = countryName(answers.residenceCountry ?? '');
  for (const key of ['field', 'role', 'organization', 'timeline', 'achievements', 'intendedWork'] as const) {
    if (fields.includes(key) && next.professional[key] !== answers[key]) professional[key] = answers[key] ?? '';
  }
  if (Object.keys(profile).length) next = applyAction(next, { type: 'profile', patch: { ...profile, confirmed: false } });
  if (Object.keys(professional).length) next = applyAction(next, { type: 'professional', patch: professional });
  return next;
}
function applyCurrentIntakeStep(state: CaseState, step: CurrentIntakeStep, answers: IntakeAnswers): CaseState {
  if (state.mode === 'sample') throw new Error('Sign in to save a personal intake.');
  const sequence = getIntakeSteps();
  const position = sequence.indexOf(step);
  const currentStep = currentIntakeStep(state);
  if (position > sequence.indexOf(currentStep)) throw new Error('Complete the earlier intake questions first.');
  const current = currentIntakeAnswers(state);
  const merged = mergeIntakeStepAnswers(current, answers, step);
  for (const key of INTAKE_STEP_FIELDS[step]) if (typeof merged[key] === 'string') Object.assign(merged, { [key]: (merged[key] as string).trim() });
  if (merged.birthCountry !== 'OTHER') merged.birthCountryOther = '';
  // Historical evidence choices remain in the Guide and are never reseeded by intake.
  if (step === 'profile' && merged.visaType !== 'eb1a') { merged.criteria = []; merged.criteriaUnsure = false; merged.majorAward = ''; }
  // A visa change may invalidate the category, but never erases specific expertise.
  if (!fieldCategories(merged.visaType).some(category => category.id === merged.fieldCategory)) merged.fieldCategory = '';
  const error = intakeStepError(merged, step);
  if (error) throw new Error(error);
  for (const previous of sequence.slice(0, position)) {
    const previousError = intakeStepError(merged, previous);
    if (previousError) throw new Error(previousError);
  }
  const next = syncCurrentIntake(state, merged, INTAKE_STEP_FIELDS[step]);
  const completedAt = step === 'field' ? new Date().toISOString() : undefined;
  const previousCompletion = firstCompletion(state);
  next.intake = {
    version: 2, step: completedAt ? 'field' : sequence[position + 1], answers: merged,
    ...(completedAt ? { completedAt } : {}),
    ...(previousCompletion || completedAt ? { firstCompletedAt: previousCompletion ?? completedAt } : {}),
    ...(state.intake?.criteriaInitializedAt ? { criteriaInitializedAt: state.intake.criteriaInitializedAt } : {}),
  };
  next.updatedAt = new Date().toISOString();
  return next;
}
