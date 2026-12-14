import assert from 'node:assert/strict';
import test from 'node:test';
import example from '../skills/prepare-real-appraiser-valuation/examples/synthetic-row-house.json' with { type: 'json' };
import { planRequesterForm, planWorkingRecord } from '../src/valuation/plan.js';
import { evaluateWorkingRecord } from '../src/valuation/working.js';

test('the Forge form plan follows requester, program, property and family scopes from the valuation skill', () => {
  const intake = {
    bank: ' HDFC BANK LTD ',
    branch: 'Vidhyadhar Nagar',
    type: 'Independent house',
    requesterPropertyType: 'Row House',
    reportType: 'Land and Building',
  };
  const form = planRequesterForm(intake);
  assert.equal(form.form, 'hdfc-standard');
  assert.equal(form.status, 'observed working form');
  const boundaries = form.sections.flatMap((s) => s.fields).find((f) => f.key === 'boundaries');
  assert.deepEqual(boundaries.columns, [
    'Direction',
    'As per document',
    'As per plan if supplied',
    'As verified on site',
  ]);
  assert.equal(planRequesterForm({ ...intake, bank: 'IDBI Bank', branch: 'Jaipur' }).form, 'idbi');
  assert.equal(planRequesterForm({ ...intake, bank: 'Meridian Bank' }).form, 'working-record');
  assert.equal(
    planRequesterForm({ ...intake, branch: 'Different office' }).status,
    'form confirmation pending',
  );
  assert.equal(
    planRequesterForm({ ...intake, requesterPropertyType: 'Shop' }).status,
    'family confirmation pending',
  );
  assert.equal(
    planRequesterForm({
      ...intake,
      reportType: '',
      type: 'Industrial property',
      requesterPropertyType: 'Industrial',
    }).form,
    'working-record',
  );
});

test('a printed requester mismatch requires a dated confirmation naming the exact scope', () => {
  const record = structuredClone(example);
  Object.assign(record.case, { requester: 'Shivalik Small Finance Bank', branch: 'Jaipur' });
  assert.equal(planWorkingRecord(record).form, 'working-record');
  record.template_confirmation = {
    form: 'shivalik-manibhavnam',
    source: 'E4',
    reason: 'Applicable form confirmed in the engagement.',
  };
  assert.equal(planWorkingRecord(record).form, 'working-record');
  record.evidence_details.E4.confirms = [
    {
      form: 'shivalik-manibhavnam',
      requester: 'Shivalik Small Finance Bank',
      branch: 'Jaipur',
      program: '',
      property_type: 'Row House',
    },
  ];
  assert.equal(planWorkingRecord(record).status, 'case-confirmed working form');
  record.case.branch = 'Other branch';
  assert.equal(planWorkingRecord(record).form, 'working-record');
});

const working = (record, key) =>
  evaluateWorkingRecord(record).working.find((row) => row.key === key);
test('the skill’s reference case gives the same evidence-backed component, stage, market and disposal values', () => {
  const result = evaluateWorkingRecord(example);
  const numbers = Object.fromEntries(result.working.map((r) => [r.key, r.number]));
  for (const [id, expected] of Object.entries({
    land_value: '900000',
    net_construction: '216000',
    market: '1116000',
    completed: '1332000',
    realizable: '892800',
    forced: '809100',
  }))
    assert.equal(numbers[id], expected, id);
  assert.equal(working(example, 'government').state, 'pending');
  assert.match(working(example, 'land_value').calculation, /900 sq.ft/);
  assert.ok(working(example, 'market').sources.includes('E3'));
  assert.equal(result.sections[0].heading, 'A. General details');
});

test('missing identity or effective date holds dependent values, and conflicting amount words are visible', () => {
  const record = structuredClone(example);
  record.fields.forced_words = { text: 'Incorrect amount in words', sources: ['E1'] };
  assert.equal(working(record, 'forced_words').state, 'conflict');
  record.fields.identity = { state: 'pending', reason: 'Which parcel is uncertain.' };
  assert.equal(working(record, 'market').state, 'pending');
  delete record.fields.identity;
  record.case.effective_date = '';
  assert.equal(working(record, 'market').state, 'pending');
});

test('dated evidence, matching area basis and an output-specific disposal policy govern arithmetic', () => {
  const record = structuredClone(example);
  record.fields.parcel_rate.number = '0';
  assert.equal(working(record, 'land_value').number, '0');
  record.fields.parcel_rate.basis = 'carpet';
  assert.equal(working(record, 'market').state, 'pending');
  record.fields.parcel_rate = structuredClone(example.fields.parcel_rate);
  record.fields.parcel_rate.sources = ['E6'];
  assert.equal(working(record, 'land_value').state, 'pending');
  record.fields.parcel_rate.sources = ['E3'];
  record.evidence_details.E3.as_of = '2025-03-26';
  assert.equal(working(record, 'land_value').state, 'pending');
  record.evidence_details.E3.as_of = '2025-03-25';
  record.fields.forced_pct.applies_to = [{ output: 'distress', base: 'market' }];
  assert.equal(working(record, 'forced').state, 'pending');
  Object.assign(record.fields.market.calc, { rounding: 'down', places: -6 });
  assert.equal(working(record, 'market').state, 'pending');
  record.fields.market.calc.rounding_source = 'E4';
  record.evidence_details.E4.rounding = [{ output: 'market', mode: 'down', places: -6 }];
  assert.equal(working(record, 'market').number, '1000000');
});

test('the workings reject duplicate land interests, incompatible monetary subtotals and unsupported direct values', () => {
  const record = structuredClone(example);
  for (const key of ['parcel_area', 'parcel_rate', 'land_value'])
    record.fields[key + '_copy'] = structuredClone(record.fields[key]);
  Object.assign(record.fields.land_value_copy, {
    component: 'other-label',
    valuation_basis: 'market_component',
  });
  record.fields.land_value_copy.calc.args = ['parcel_area_copy', 'parcel_rate_copy'];
  record.fields.market.calc.args = ['land_value', 'land_value_copy', 'net_construction'];
  assert.equal(working(record, 'market').state, 'pending');
  record.fields.market.calc.args = ['net_construction', 'completed_build'];
  assert.equal(working(record, 'market').state, 'pending');
  record.fields.market = {
    number: '500',
    unit: 'INR',
    adoption: 'Unrelated rate',
    sources: ['E5'],
  };
  record.evidence_details.E5.outputs = ['market'];
  assert.equal(working(record, 'market').state, 'pending');
});
