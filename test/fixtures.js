import { STAGES, openCase } from '../src/model.js';
import { applyCommand } from '../src/workflow.js';
import { evaluate, recordChecks } from '../src/checks.js';
export const config = {
  firm: 'Northstar',
  unit: 'sq ft',
  bank: 'Meridian',
  types: ['Independent house', 'Vacant land'],
  workType: '10',
  correctionType: '11',
  fieldTeam: ['field', 'other'],
  offices: ['office'],
  reviewers: ['office'],
  approvers: ['signer'],
  sopPage: '',
  bankPage: '',
  historyKey: '',
  mapping: Object.fromEntries(STAGES.map((s, i) => [s, String(i + 1)])),
};
export const intake = {
  bank: 'Meridian',
  applicant: 'Example owner',
  address: '42 Fictional Road',
  propertyId: 'Jaipur / 42',
  type: 'Independent house',
  purpose: 'Mortgage',
  due: '2026-12-21',
};
export const issue = {
  id: '100',
  key: 'VAL-24',
  projectId: '20',
  typeId: '10',
  statusId: '1',
  assignee: 'office',
  attachments: [],
};
export const startCase = () => openCase(intake, config, issue, 'office', '2026-12-11T08:00:00Z');
export const form = {
  access: 'Full access',
  verified: true,
  present: 'Owner',
  actualAddress: intake.address,
  plotNo: '42',
  road: 'Public road',
  north: '43',
  south: 'Road',
  east: '41',
  west: '39',
  unit: 'sq ft',
  plotLength: '40',
  plotWidth: '30',
  area: '1450',
  basis: 'Physical measurement',
  floorSchedule: 'Ground 800, first 650',
  deviations: 'A measured 130 sq ft first-floor extension accounts for the increase.',
  documents: 'Deed seen',
  notes: 'Extension observed',
  response: 'Interior photos pending',
};
export const photos = startCase().brief.photos.map((category, i) => ({
  id: String(i + 1),
  name: 'photo-' + i + '.jpg',
  mime: 'image/jpeg',
  category,
  caption: '',
}));
export const sources = {
  pages: [],
  history: {
    key: 'VAL-19',
    propertyId: intake.propertyId,
    area: '1320',
    areaKind: 'Built-up area',
    basis: form.basis,
    unit: 'sq ft',
    version: '1',
  },
};
export function env(id, extras = {}) {
  return {
    actor: id,
    config,
    time: '2026-12-11T09:00:00Z',
    roles: {
      office: id === 'office',
      review: id === 'office',
      approve: id === 'signer',
      field: ['field', 'other'].includes(id),
    },
    sources,
    attachments: photos,
    ...extras,
  };
}

// A persisted inspection from the release that submitted drafts to the office for review.
export function legacySubmission(c, data, context) {
  const saved = applyCommand(c, 'saveField', data, context);
  saved.phase = 'Evidence review';
  saved.submissions.push({
    version: 1,
    time: context.time,
    actor: context.actor,
    form: structuredClone(saved.form),
    evidence: structuredClone(saved.evidence),
  });
  recordChecks(saved, evaluate(saved, context.sources, context.attachments));
  return saved;
}
