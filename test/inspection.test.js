import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, ownerOf } from '../src/workflow.js';
import { startCase, form, photos, env } from './fixtures.js';
const assign = (c) => applyCommand(c, 'assign', { accountId: 'field' }, env('office'));
const start = () => applyCommand(assign(startCase()), 'start', {}, env('field'));
test('readiness selects from the configured roster and a rejection goes to a configured office', () => {
  const office = env('office');
  const opened = { ...startCase(), officeOwner: 'admin' };
  const first = applyCommand(opened, 'readyForProcessing', { accountId: 'unconfigured' }, office);
  const next = applyCommand({ ...opened, issueId: '101' }, 'readyForProcessing', {}, office);
  assert.equal(ownerOf(first), 'field');
  assert.equal(ownerOf(next), 'other');
  assert.throws(() => applyCommand(first, 'decline', { reason: 'Away' }, env('other')), /assigned/);
  const rejected = applyCommand(first, 'decline', { reason: 'Away' }, env('field'));
  assert.equal(ownerOf(rejected), 'office');
  assert.equal(ownerOf(applyCommand(rejected, 'readyForProcessing', {}, office)), 'other');
});
test('only the assigned executive starts inspection; an office employee confirms the brief', () => {
  const c = assign(startCase());
  assert.equal(c.status, 'Assigned');
  assert.throws(() => applyCommand(c, 'start', {}, env('other')), /assigned/i);
  assert.throws(
    () => applyCommand(startCase(), 'assign', { accountId: 'unknown' }, env('office')),
    /field/i,
  );
  assert.equal(start().phase, 'Inspection in progress');
});
test('third decline returns the case to the office for escalation with its reason', () => {
  let c = startCase();
  for (let i = 0; i < 3; i++)
    c = applyCommand(assign(c), 'decline', { reason: 'Outside territory' }, env('field'));
  assert.equal(c.status, 'New request');
  assert.equal(c.phase, 'Assignment rejected');
  assert.equal(ownerOf(c), 'office');
  assert.equal(c.escalated, true);
  assert.equal(c.fieldOwner, null);
  assert.match(c.audit.at(-1).event, /Outside territory/);
});
const draft = { form, evidence: photos };
const check = (c, data = draft, context = env('field')) =>
  applyCommand(c, 'checkData', data, context);
const submit = (c, data = {}, context = env('field')) => applyCommand(c, 'submit', data, context);

test('only the assigned field executive can check and submit one passed case document', () => {
  const initial = start();
  assert.throws(() => submit(initial, { ...draft, passed: true }), /Check data/i);
  assert.throws(() => check(initial, draft, env('other')), /assigned/i);
  const checked = check(initial);
  assert.equal(checked.fieldCheck.passed, true);
  assert.equal(checked.submissions.length, 0);
  assert.equal(checked.accepted, 0);
  assert.throws(() => submit(checked, {}, env('office')), /assigned/i);
  const accepted = submit(checked);
  assert.equal(accepted.phase, 'Field report');
  assert.equal(ownerOf(accepted), 'field');
  assert.equal(accepted.accepted, 1);
  assert.equal(accepted.submissions.length, 1);
  assert.equal(accepted.submissions[0].form.area, '1450');
  assert.throws(() => submit(accepted), /locked|editable|collection/i);
  assert.throws(() => check(accepted), /locked|editable|collection/i);
  assert.throws(
    () => applyCommand(accepted, 'saveField', draft, env('field')),
    /locked|collection|editable/i,
  );
  assert.throws(
    () => applyCommand(accepted, 'reopen', { reason: 'Redo' }, env('office')),
    /locked/i,
  );
});

test('failed checks keep a draft editable and never create a submission', () => {
  for (const data of [
    { form: { ...form, access: 'Partial access' }, evidence: photos },
    { form: { ...form, actualAddress: '' }, evidence: photos },
    { form: { ...form, area: 'Infinity' }, evidence: photos },
    { form: { ...form, deviations: '' }, evidence: photos },
    { form, evidence: photos.filter((photo) => photo.category !== 'Bedroom') },
  ]) {
    const failed = check(start(), data);
    assert.equal(failed.fieldCheck.passed, false);
    assert.equal(failed.submissions.length, 0);
    assert.throws(() => submit(failed), /Check data/i);
    assert.equal(submit(check(failed)).accepted, 1);
  }
});

test('a repeated check preserves the receipt until a checked input or source changes', () => {
  const later = env('field', { time: '2026-12-13T12:00:00Z' });
  for (const evidence of [photos, photos.filter((photo) => photo.category !== 'Bedroom')]) {
    const inputs = { form, evidence };
    const first = check(start(), inputs);
    assert.deepEqual(check(first, inputs, later), first);

    const edited = check(
      first,
      { form: { ...form, notes: 'Boundary measured twice.' }, evidence },
      later,
    );
    assert.equal(edited.audit.length, first.audit.length + 1);
    assert.equal(edited.fieldCheck.time, later.time);

    const sources = { ...later.sources, history: { ...later.sources.history, version: 'revised' } };
    assert.notEqual(
      check(first, inputs, { ...later, sources }).fieldCheck.stamp,
      first.fieldCheck.stamp,
    );
  }
});

test('field edits, exhibit changes and source revisions invalidate a previous pass', () => {
  const passed = check(start());
  const changed = { ...draft, form: { ...form, notes: 'A new observation' } };
  assert.throws(() => submit(passed, changed), /Check data/i);
  assert.throws(
    () => submit(applyCommand(passed, 'saveField', changed, env('field'))),
    /Check data/i,
  );
  assert.throws(
    () => submit(passed, { form, evidence: photos.map((p) => ({ ...p, caption: 'Edited' })) }),
    /Check data/i,
  );
  const context = env('field');
  assert.throws(
    () => submit(passed, {}, { ...context, attachments: photos.slice(1) }),
    /Check data/i,
  );
  const sources = {
    ...context.sources,
    history: { ...context.sources.history, version: 'updated' },
  };
  assert.throws(() => submit(passed, {}, { ...context, sources }), /Check data/i);
  assert.equal(
    submit(passed, {}, { ...context, attachments: [...photos, { id: 'unused' }] }).accepted,
    1,
  );
});

test('an inaccessible source or missing bank-required exhibit blocks even an explained draft', () => {
  const source = { kind: 'Confluence', label: 'Bank guide', href: '/wiki/7', version: 1 };
  for (const pages of [
    [{ role: 'bank', unavailable: true }],
    [{ role: 'bank', source, photos: ['Staircase'] }],
  ]) {
    const checked = check(start(), draft, env('field', { sources: { pages } }));
    assert.equal(checked.fieldCheck.passed, false);
    assert.throws(() => submit(checked), /Check data/i);
  }
});
test('evidence must come from this issue, carry the correct file type, and be distinct', () => {
  const c = start();
  for (const evidence of [
    [{ id: 'foreign', category: 'Kitchen' }],
    [photos[0], { ...photos[0], category: 'Kitchen' }],
  ]) {
    assert.throws(
      () => applyCommand(c, 'saveField', { form, evidence }, env('field')),
      /attachment|once/i,
    );
  }
  assert.throws(
    () =>
      applyCommand(
        c,
        'saveField',
        { form, evidence: [photos[0]] },
        env('field', { attachments: [{ ...photos[0], mime: 'application/pdf' }] }),
      ),
    /image/i,
  );
});
