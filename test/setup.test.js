import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGES,
  CURRENT_STAGES,
  normalizeConfig,
  capabilities,
  openCase,
  inspectionTemplate,
} from '../src/model.js';

const statusIds = ['1', '2', '3'];
const configInput = {
  firm: 'Northstar',
  unit: 'sq ft',
  bank: 'Meridian',
  types: ['Independent house', 'Vacant land'],
  workType: '10',
  correctionType: '11',
  mapping: Object.fromEntries(STAGES.map((s) => [s, '1'])),
  offices: ['office'],
  fieldTeam: ['field'],
  reviewers: ['review'],
  approvers: ['signer'],
};
const config = () =>
  normalizeConfig(configInput, { workTypes: ['10'], subTypes: ['11'], statusIds });
const request = {
  bank: 'Meridian',
  applicant: 'Fictional owner',
  address: '42 Garden Rd',
  propertyId: 'Plot 42',
  type: 'Independent house',
  purpose: 'Mortgage',
  due: '2026-12-21',
};
test('six current statuses map to the work type and older projects retain their archive mappings', () => {
  assert.deepEqual(CURRENT_STAGES, [
    'New request',
    'Assigned',
    'Data collection',
    'Report review',
    'Submitted',
    'Closed',
  ]);
  const modern = normalizeConfig(
    {
      ...configInput,
      mapping: Object.fromEntries(CURRENT_STAGES.map((s) => [s, s === 'Submitted' ? '3' : '2'])),
    },
    { workTypes: ['10'], subTypes: ['11'], statusIds },
  );
  assert.equal(modern.mapping['Report approved'], '3');
  assert.equal(modern.mapping['Report rejected'], '2');
  assert.deepEqual(config().mapping, configInput.mapping);
  assert.throws(
    () =>
      normalizeConfig(
        { ...configInput, mapping: { ...configInput.mapping, Closed: 'unknown' } },
        { workTypes: ['10'], subTypes: ['11'], statusIds },
      ),
    /status/i,
  );
  assert.throws(
    () =>
      normalizeConfig(
        { ...configInput, correctionType: '10' },
        { workTypes: ['10'], subTypes: ['11'], statusIds },
      ),
    /subtask/i,
  );
});
test('app capabilities follow project permission and configured accounts', () => {
  assert.equal(capabilities(config(), 'visitor', {}).office, false);
  assert.equal(capabilities(config(), 'office', {}).office, true);
  assert.equal(capabilities(config(), 'review', {}).approve, false);
  assert.equal(capabilities(config(), 'signer', {}).approve, true);
  assert.equal(capabilities(config(), 'admin', { admin: true }).review, true);
});
test('intake freezes the template, case identity and audit actor', () => {
  const c = openCase(
    request,
    config(),
    { id: '100', key: 'VAL-24', projectId: '20' },
    'office',
    '2026-12-11T08:00:00Z',
  );
  assert.equal(c.status, 'New request');
  assert.deepEqual(c.audit[0].actor, 'office');
  assert.equal(c.intake.propertyId, 'Plot 42');
  assert.ok(c.brief.photos.includes('Bedroom'));
  assert.throws(
    () => openCase({ ...request, address: '  ' }, config(), {}, 'office', 'now'),
    /address/i,
  );
  assert.throws(
    () => openCase({ ...request, type: 'Industrial property' }, config(), {}, 'office', 'now'),
    /property type/i,
  );
  assert.throws(
    () => openCase({ ...request, due: '2026-02-31' }, config(), {}, 'office', 'now'),
    /date/i,
  );
});
test('land templates omit interior categories and building measurements', () => {
  const t = inspectionTemplate('Vacant land');
  assert.equal(t.areaKind, 'Plot area');
  assert.ok(!t.photos.includes('Kitchen'));
  assert.ok(!t.fields.includes('floorSchedule'));
});
