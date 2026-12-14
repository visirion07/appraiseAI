import library from './skill-text.json' with { type: 'json' };
import catalogue from '../skills/prepare-real-appraiser-valuation/assets/requester-forms.json' with { type: 'json' };
import reportFields from '../skills/prepare-real-appraiser-valuation/assets/report-fields.json' with { type: 'json' };
import { engagementCase, familyProblem, planRequesterForm } from './valuation/plan.js';

const pageLength = 4000;
const texts = new Map(
  library.documents.map((doc) => [
    doc.id,
    doc.text ??
      JSON.stringify(doc.id === 'requester-forms' ? catalogue : reportFields, null, 2) + '\n',
  ]),
);
const documents = library.documents.map(({ id, title, path }) => ({
  id,
  title,
  path,
  pages: Math.ceil(texts.get(id).length / pageLength),
}));
export function skillKnowledge(id, page = 1) {
  if (!id) return { edition: library.edition, documents };
  const doc = documents.find((item) => item.id === id);
  if (!doc) throw new Error('Choose a registered knowledge source.');
  const n = Number(page);
  if (!Number.isSafeInteger(n) || n < 1 || n > doc.pages)
    throw new Error('Choose a valid knowledge source page.');
  return {
    edition: library.edition,
    ...doc,
    page: n,
    text: texts.get(id).slice((n - 1) * pageLength, n * pageLength),
  };
}

const template = texts.get('case-template');
const sections = [...template.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
const familyNotes = template
  .match(/^For a parcel .+$/m)[0]
  .match(/For (?:a parcel|improvements|a unit)[^.]+\./g);
const fieldItems = new Set([
  'jurisdiction',
  'landmark',
  'coordinates',
  'distance_branch',
  'identification',
  'locality',
  'permitted_use',
  'ownership',
  'encumbrance',
  'tenure_status',
  'vacancy',
  'contact_identity',
  'rent',
  'rent_rows',
  'tax_maintenance',
  'amenities',
  'unit_count',
  'composition',
  'age_life',
  'exterior',
  'frame',
  'common_condition',
  'interior',
  'finish_quality',
  'approvals',
  'plan_ref',
  'permission_ref',
  'plan_conformity',
  'plan_stage',
  'demolition',
  'stage',
  'fsi',
  'alleged_encroachment',
  'letter_match',
  'other_ownership',
  'cooperation',
  'electricity',
  'document_quality',
  'location_check',
  'references',
  'climate',
  'estimates',
]);
export function caseDocumentPlan(intake, form = {}, reportPlan = planRequesterForm(intake, form)) {
  const engagement = engagementCase(intake, form);
  const family = engagement.report_type.trim().toLowerCase();
  const familyGuidance =
    familyProblem({ case: engagement }) ||
    familyNotes[family === 'land' ? 0 : family === 'flat' ? 2 : 1];
  const items = new Map();
  for (const section of reportPlan.sections)
    for (const { key, label } of section.fields)
      if (fieldItems.has(key)) items.set(key, { key, label, section: section.heading });
  return {
    edition: library.edition,
    sections,
    formId: reportPlan.form,
    formTitle: reportPlan.title,
    formStatus: reportPlan.status,
    formEdition: reportPlan.edition,
    familyGuidance,
    requesterItems: [...items.values()],
    instructions: reportPlan.instructions,
    routingNotes: reportPlan.notes,
  };
}
export function caseKnowledge(intake, form = {}) {
  const formPlan = planRequesterForm(intake, form);
  return { ...skillKnowledge(), caseDocument: caseDocumentPlan(intake, form, formPlan), formPlan };
}
