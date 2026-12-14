import test from 'node:test';
import assert from 'node:assert/strict';
import { startCase, form, photos } from './fixtures.js';
import { valuationDraft } from '../src/valuation/draft.js';
import { buildWorkingDocument } from '../src/valuation/document.js';
import { normalizeReportDocument, reportDocumentText } from '../src/report-document.js';

function accepted() {
  const c = startCase();
  c.submissions = [
    {
      version: 1,
      actor: 'first-field-agent',
      time: '2026-12-05T10:00:00Z',
      form: { ...form, area: '1320' },
      evidence: [],
    },
    {
      version: 2,
      actor: 'current-field-agent',
      time: '2026-12-13T10:00:00Z',
      form: { ...form },
      evidence: structuredClone(photos),
    },
  ];
  c.accepted = 2;
  c.form.area = '9999';
  return c;
}

test('accepted file, quantities and officer decisions appear as editable blocks in the neutral report', () => {
  const c = accepted();
  const snapshot = c.submissions[1];
  const result = valuationDraft(c, snapshot);
  assert.equal(result.plan.form, 'working-record');
  assert.equal(
    result.sections
      .find((s) => s.heading === 'Value conclusions for review')
      .items.find((i) => i.key === 'market').state,
    'pending',
  );
  const r = {
    time: '2026-12-13T10:00:10Z',
    version: 2,
    submission: 2,
    conclusions: 'Existing Rovo narrative.',
  };
  const doc = normalizeReportDocument(
    buildWorkingDocument(c, r, {
      'Documents and physical verification': 'Approved and measured areas differ.',
    }),
  );
  const text = reportDocumentText(doc);
  for (const fragment of [
    'Example owner',
    '42 Fictional Road',
    '1450',
    'Ground 800, first 650',
    'A measured 130 sq ft',
    'Documents and physical verification',
    'Valuation working',
    'Value conclusions for review',
    'photo-0.jpg',
    'Approved and measured areas differ.',
    'Existing Rovo narrative.',
  ])
    assert.ok(text.includes(fragment), fragment);
  assert.ok(!text.includes('9999'));
  const image = doc.content.find((n) => n.type === 'attachment_image');
  assert.equal(image.attrs.id, photos[0].id);
  assert.equal(doc.content.find((n) => n.type === 'table').type, 'table');
  const old = buildWorkingDocument(c, { ...r, submission: 1 });
  assert.ok(reportDocumentText(old).includes('1320'));
  assert.ok(!reportDocumentText(old).includes('photo-0.jpg'));
});

test('coded evidence produces dated, traceable value indications; raw quotes never auto-adopt a final value', () => {
  const c = accepted();
  c.intake.effectiveDate = '2026-12-13';
  const s = c.submissions[1];
  s.form.handoff = {
    sources: [
      {
        id: 'E-1',
        title: 'Survey and plan',
        kind: 'plan',
        date: '2026-12-03',
        locator: 'Sheet 2',
        availability: 'copy',
      },
      {
        id: 'E-2',
        title: 'Comparable sale A',
        kind: 'sale-comparable',
        date: '2026-12-10',
        locator: 'Deed p. 4',
        availability: 'copy',
        attachmentId: '681',
      },
      {
        id: 'E-3',
        title: 'Construction quote',
        kind: 'construction-cost',
        date: '2026-12-10',
        locator: 'Sheet 2',
        availability: 'referenced-only',
      },
    ],
    components: [
      {
        component: 'Parcel A',
        basis: 'land',
        measured: '100',
        sanctioned: '90',
        unit: 'sq yd',
        source: 'E-1',
      },
    ],
    market: [
      {
        kind: 'comparable',
        component: 'Parcel A',
        description: 'Sale of adjacent plot',
        date: '2026-12-10',
        rate: '1000',
        currency: 'INR',
        unit: 'sq ft',
        areaBasis: 'land',
        source: 'E-2',
      },
    ],
  };
  const indicator = () => valuationDraft(c, s).indications[0];
  assert.equal(indicator().number, '900000');
  assert.equal(indicator().unit, 'INR');
  assert.deepEqual(indicator().sources.sort(), ['E-1', 'E-2']);
  assert.match(indicator().calculation, /900 sq.ft/);
  const report = buildWorkingDocument(c, { version: 1, submission: 2, conclusions: 'Recorded.' });
  assert.ok(JSON.stringify(report).includes('/rest/api/3/attachment/content/681'));
  assert.ok(JSON.stringify(report).includes('/browse/VAL-24'));
  assert.ok(reportDocumentText(report).includes('Deed p. 4'));
  assert.equal(
    valuationDraft(c, s)
      .sections.flatMap((section) => section.items)
      .find((field) => field.key === 'market').state,
    'pending',
  );
  s.form.handoff.sources[1].availability = 'referenced-only';
  assert.equal(indicator().state, 'pending');
  s.form.handoff.sources[1].availability = 'copy';
  s.form.handoff.market[0].date = '2026-12-14';
  assert.equal(indicator().state, 'pending');
  s.form.handoff.market[0].date = '2026-12-10';
  s.form.handoff.market[0].areaBasis = 'carpet';
  assert.equal(indicator().state, 'pending');
});

test('lender form uses real section labels and table columns while captions, evidence and firm answers survive in the report', () => {
  const c = accepted(),
    s = c.submissions[1];
  Object.assign(c.intake, {
    bank: 'HDFC BANK LTD',
    branch: 'Vidhyadhar Nagar',
    reportType: 'Land and Building',
    requesterPropertyType: 'Row House',
  });
  s.evidence[0].caption = 'Front of the inspected house';
  c.brief.caseDocument = {
    requesterItems: [
      { key: 'plan_ref', label: 'Approving authority, sanctioned plan number and date' },
    ],
  };
  s.form.approvedUse = 'Residence, sanctioned plan P-19';
  s.form.commonRights = 'Access over common stairs';
  s.form.saleable = '1620';
  s.form.handoff = {
    observations: [
      {
        item: 'Kitchen fit-out',
        documented: 'Wood finish',
        observed: 'Oak panels',
        source: 'S1',
        gap: 'Confirm model',
      },
      {
        item: 'Approving authority, sanctioned plan number and date',
        observed: 'Plan P-19 approved by the local authority',
        source: 'S1',
      },
    ],
    boundaries: [
      {
        direction: 'North',
        deed: 'Plot 43',
        observed: 'Plot 43',
        unit: 'ft',
        difference: 'Boundary wall 1 ft inside the line',
      },
    ],
    components: [
      {
        component: 'Main floor',
        use: 'Retail',
        basis: 'built up',
        measured: '800',
        unit: 'sq ft',
        limitation: 'Store was occupied',
      },
    ],
    formatAnswers: { parking: 'South parking confirmed' },
  };
  const source = valuationDraft(c, s);
  assert.equal(source.facts.plan_ref.text, 'Plan P-19 approved by the local authority');
  const doc = buildWorkingDocument(c, {
    submission: 2,
    version: 1,
    time: s.time,
    conclusions: 'Valuer narrative.',
  });
  const text = reportDocumentText(doc);
  for (const fragment of [
    'Standard Valuation Report',
    'A. General details',
    'As per plan if supplied',
    'Oak panels',
    'Front of the inspected house',
    'South parking confirmed',
    'Access over common stairs',
    '1620',
    'Store was occupied',
    'Boundary wall 1 ft inside the line',
  ])
    assert.ok(text.includes(fragment), fragment);
});
