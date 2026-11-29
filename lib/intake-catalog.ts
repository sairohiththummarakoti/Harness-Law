export const LEGACY_VISA_OPTIONS = [
  { id: 'eb1a', label: 'EB-1A', description: 'Extraordinary ability · green card' },
  { id: 'o1', label: 'O-1', description: 'Extraordinary ability or achievement · temporary work' },
  { id: 'eb2niw', label: 'EB-2 NIW', description: 'National interest waiver · green card' },
  { id: 'eb1b', label: 'EB-1B', description: 'Outstanding professors and researchers' },
  { id: 'eb1c', label: 'EB-1C', description: 'Multinational managers and executives' },
  { id: 'e1', label: 'E-1', description: 'Treaty trader' },
  { id: 'e2', label: 'E-2', description: 'Treaty investor' },
  { id: 'l1', label: 'L-1', description: 'Intracompany transfer' },
  { id: 'tn', label: 'TN', description: 'Canadian and Mexican professionals' },
  { id: 'h1b', label: 'H-1B', description: 'Specialty occupation' },
  { id: 'k1', label: 'K-1', description: 'Fiancé(e) of a U.S. citizen' },
  { id: 'marriage', label: 'Marriage-based green card', description: 'Immigration through your spouse' },
  { id: 'family', label: 'Family-based green card', description: 'Immigration through a qualifying relative' },
  { id: 'perm', label: 'PERM labor certification', description: 'An employer-sponsored immigration step' },
  { id: 'consular', label: 'Consular processing', description: 'Applying for a visa through a U.S. embassy or consulate' },
  { id: 'other', label: 'Another visa or immigration process', description: 'Describe your interest in the final notes' },
  { id: 'unsure', label: 'I’m not sure yet', description: 'Save your background and explore your options' },
] as const;

export const VISA_OPTIONS = LEGACY_VISA_OPTIONS.filter(option => option.id === 'eb1a' || option.id === 'o1');
export type VisaType = typeof LEGACY_VISA_OPTIONS[number]['id'];
export const VISA_IDS = VISA_OPTIONS.map(option => option.id);
export const LEGACY_VISA_IDS = LEGACY_VISA_OPTIONS.map(option => option.id);

export const INTAKE_STEP_LABELS = {
  profile: 'Your profile', countries: 'Countries & citizenship', address: 'Mailing address', field: 'Your field',
  basics: 'About you', visa: 'Your plans', birth: 'Country of birth',
  citizenships: 'Citizenship', background: 'Your work', criteria: 'Your experience', review: 'Review',
} as const;

export const E1_TREATY_URL = 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/fees/treaty.html';

// USCIS broad categories; subfields are practical examples, not an exhaustive official list.
export const USCIS_FIELD_CATEGORIES = [
  { id: 'sciences', label: 'Sciences', examples: ['Artificial intelligence & machine learning', 'Computer science & software engineering', 'Data science & statistics', 'Cybersecurity', 'Electrical & electronic engineering', 'Mechanical & civil engineering', 'Biomedical engineering', 'Medicine & clinical research', 'Biotechnology & genetics', 'Biology & life sciences', 'Chemistry & materials science', 'Physics & astronomy', 'Earth & environmental sciences', 'Mathematics', 'Social & behavioral sciences', 'Agriculture & food science'] },
  { id: 'arts', label: 'Arts', examples: ['Visual & fine arts', 'Music & composition', 'Dance & choreography', 'Theater & performance', 'Literature & creative writing', 'Photography', 'Architecture', 'Fashion & textile design', 'Graphic & digital design', 'Culinary arts', 'Animation & interactive media'] },
  { id: 'education', label: 'Education', examples: ['Teaching & pedagogy', 'Higher education', 'Educational research', 'Curriculum & instructional design', 'Educational leadership', 'Learning technology', 'Special education'] },
  { id: 'business', label: 'Business', examples: ['Entrepreneurship & company leadership', 'Finance & investment', 'Economics', 'Management & strategy', 'Product management', 'Marketing & advertising', 'Operations & supply chain', 'Business analytics', 'Human resources & organizational development', 'Real estate & development'] },
  { id: 'athletics', label: 'Athletics', examples: ['Professional or competitive sport', 'Coaching', 'Athletic training & performance', 'Sports science', 'Sport officiating'] },
  { id: 'film-tv', label: 'Motion pictures & television', examples: ['Film or television acting', 'Directing & producing', 'Screenwriting', 'Cinematography', 'Film & television editing', 'Visual effects', 'Production design', 'Film & television sound'] },
] as const;
export function fieldCategories(visaType: string) {
  return USCIS_FIELD_CATEGORIES.filter(category => visaType === 'o1' || category.id !== 'film-tv');
}
export const USCIS_EB1_URL = 'https://www.uscis.gov/working-in-the-united-states/permanent-workers/employment-based-immigration-first-preference-eb-1';
export const USCIS_O1_URL = 'https://www.uscis.gov/working-in-the-united-states/temporary-workers/o-1-visa-individuals-with-extraordinary-ability-or-achievement';
