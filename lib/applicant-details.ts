import type { CaseState } from './model';

/** Retain older worksheet-only answers without replacing newer profile edits. */
export function legacyApplicantDetails(state: CaseState) {
  return [
    { key: 'fullName' as const, target: 'profile' as const, label: 'Full legal name', savedValue: state.forms.fullName, currentValue: state.profile.fullName },
    { key: 'country' as const, target: 'profile' as const, label: 'Country of residence', savedValue: state.forms.country, currentValue: state.profile.country },
    { key: 'address' as const, target: 'profile' as const, label: 'Mailing address', savedValue: state.forms.address, currentValue: state.profile.address },
    { key: 'intendedWork' as const, target: 'professional' as const, label: 'Intended work in the United States', savedValue: state.forms.intendedWork, currentValue: state.professional.intendedWork },
  ].filter(item => item.savedValue.trim() && item.savedValue.trim() !== item.currentValue.trim());
}
