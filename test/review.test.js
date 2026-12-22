import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, readyForAcceptance, recordChecks } from '../src/checks.js';
import { applyCommand } from '../src/workflow.js';
import { startCase, env, form, photos, sources, legacySubmission } from './fixtures.js';

export function submitted(evidence = photos) {
  let c = applyCommand(startCase(), 'assign', { accountId: 'field' }, env('office'));
  c = applyCommand(c, 'start', {}, env('field'));
  return legacySubmission(c, { form, evidence }, env('field'));
}
const decide = (c, id, choice, reason = 'Extension verified on site') =>
  applyCommand(c, 'decide', { id, choice, reason }, env('office'));
test('built-up area and missing photos have separate, traceable findings', () => {
  const c = submitted(photos.filter((p) => !['Bedroom', 'Living room'].includes(p.category)));
  const r = evaluate(c, sources, photos);
  assert.deepEqual(
    r.flags.map((f) => f.id),
    ['photos', 'area'],
  );
  assert.equal(r.flags[1].source.href, '/browse/VAL-19');
  assert.match(r.flags[1].detail, /9.85%/);
  assert.throws(() => decide(c, 'area', 'Resolved', ''), /rationale/i);
  const exception = decide(decide(c, 'area', 'Accepted exception'), 'photos', 'Accepted exception');
  assert.equal(readyForAcceptance(exception, r), false);
});
test('area comparisons require matching property, measurement family and method; normalize square metres', () => {
  const c = submitted();
  for (const [edit, id] of [
    [{ propertyId: 'Other plot' }, 'identity'],
    [{ basis: 'Owner declared' }, 'basis'],
    [{ areaKind: 'Carpet area' }, 'basis'],
  ]) {
    assert.deepEqual(
      evaluate(c, { pages: [], history: { ...sources.history, ...edit } }, photos).flags.map(
        (f) => f.id,
      ),
      [id],
    );
  }
  assert.deepEqual(
    evaluate(c, { history: { ...sources.history, area: '134.71', unit: 'sq m' } }, photos).flags,
    [],
  );
});
test('source access failures block acceptance and a changed source invalidates an old decision', () => {
  const c = decide(submitted(), 'area', 'Accepted exception');
  const same = evaluate(c, sources, photos);
  recordChecks(c, same);
  assert.ok(c.decisions.area);
  assert.ok(readyForAcceptance(c, same));
  const denied = evaluate(
    c,
    { pages: [{ role: 'bank', unavailable: true }], history: { unavailable: true } },
    photos,
  );
  assert.equal(readyForAcceptance(c, denied), false);
  const changed = evaluate(
    c,
    { ...sources, history: { ...sources.history, version: '2', area: '1300' } },
    photos,
  );
  recordChecks(c, changed);
  assert.equal(c.decisions.area, undefined);
});
test('an existing correction retains its history and requires both a data check and subtask resolution', () => {
  let c = submitted(photos.slice(0, -1));
  c = decide(c, 'photos', 'Request correction', 'Capture the boundary');
  c = applyCommand(c, 'requestChanges', {}, env('office'));
  const unanswered = applyCommand(
    c,
    'checkData',
    { form: { ...form, response: '' }, evidence: photos },
    env('field'),
  );
  assert.equal(unanswered.fieldCheck.passed, false);
  c = applyCommand(
    c,
    'checkData',
    { form: { ...form, response: 'Added the boundary photograph' }, evidence: photos },
    env('field'),
  );
  c = applyCommand(c, 'submit', {}, env('field'));
  assert.equal(c.submissions[0].evidence.length, photos.length - 1);
  assert.equal(c.submissions[1].evidence.length, photos.length);
  assert.equal(c.corrections[0].status, 'Resubmitted');
  c = decide(c, 'area', 'Accepted exception');
  assert.throws(() => applyCommand(c, 'accept', {}, env('office')), /correction/i);
  c = applyCommand(
    c,
    'resolveCorrection',
    { number: 1, reason: 'Boundary verified' },
    env('office'),
  );
  const accepted = applyCommand(c, 'accept', {}, env('office'));
  assert.equal(accepted.accepted, 2);
  assert.equal(accepted.phase, 'Field report');
});
