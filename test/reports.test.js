import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand } from '../src/workflow.js';
import { receiveDraft, draftingContext, needsReportRequest } from '../src/report.js';
import { startCase, env, form, photos } from './fixtures.js';

const action = (c, t, p = {}, user = 'office', extra = {}) =>
  applyCommand(c, t, p, env(user, extra));
function accepted() {
  let c = action(startCase(), 'assign', { accountId: 'field' });
  c = action(c, 'start', {}, 'field');
  c = action(c, 'checkData', { form, evidence: photos }, 'field');
  return action(c, 'submit', {}, 'field');
}
const response = 'VAL-24/v1\n\nThe inspection records a measured first-floor extension.';
test('one accepted document automatically requests a report for the officer', () => {
  const c = accepted();
  assert.equal(c.status, 'Report review');
  assert.equal(c.phase, '');
  assert.equal(c.reportRequest.submission, 1);
  assert.equal(c.reportRequest.state, 'waiting');
  assert.equal(c.reports.length, 0);
  assert.throws(() => action(c, 'submitReport', { version: 1 }), /version|draft/i);
  assert.throws(() => action(c, 'submit', {}, 'field'), /locked/);
});
const edits = {
  version: 1,
  conclusions: 'Officer verified the 130 sq ft extension.',
  checks: [true, true, true, true],
};
function drafted() {
  const c = accepted();
  receiveDraft(c, response, env('office').time);
  return c;
}
test('the Rovo input comes only from the locked inspection and the output must match that case and version', () => {
  const c = accepted();
  c.form.area = '12345';
  assert.equal(draftingContext(c).inspection.area, '1450');
  assert.equal(draftingContext(c).exhibits.length, photos.length);
  for (const invalid of [
    'VAL-24/v2\nAn old draft',
    'VAL-2/v1\nWrong property',
    'V_AL-24/v1\nWrong project',
    'VAL-24/v1\n',
    'Unable to obtain input',
  ]) {
    assert.throws(() => receiveDraft(c, invalid, env('office').time), /different|narrative/);
  }
  receiveDraft(c, response, env('office').time);
  assert.equal(c.reports[0].area, '1450');
  assert.equal(c.reports[0].submission, 1);
  assert.throws(() => receiveDraft(c, response, env('office').time), /outstanding/);
  assert.throws(() => draftingContext(startCase()), /outstanding/);
  const stale = accepted();
  stale.reportRequest.submission = 2;
  assert.throws(() => draftingContext(stale), /outstanding/);
  const underscored = accepted();
  underscored.key = 'DEMO_VAL-24';
  receiveDraft(underscored, '## **DEMO_VAL-24/v1**\n\nA measured extension.', env('office').time);
  assert.equal(underscored.reports[0].submission, 1);
});
test('the officer can edit and submit the latest narrative in one step and the original draft survives', () => {
  const draft = drafted();
  for (const actor of ['field', 'signer']) {
    assert.throws(() => action(draft, 'saveReport', edits, actor), /reviewer/);
    assert.throws(() => action(draft, 'submitReport', edits, actor), /reviewer/);
  }
  assert.throws(() => action(draft, 'submitReport', { ...edits, version: 3 }), /version/);
  assert.throws(
    () => action(draft, 'submitReport', { ...edits, checks: [true, false, true, true] }),
    /checklist/,
  );
  let c = action(draft, 'saveReport', edits);
  assert.equal(c.reports[0].conclusions, edits.conclusions);
  assert.equal(c.reports[0].originalConclusions, draft.reports[0].conclusions);
  c = action(c, 'submitReport', { ...edits, conclusions: 'Final wording entered at submission.' });
  assert.equal(c.status, 'Submitted');
  assert.equal(c.reports.length, 1);
  assert.equal(c.reports[0].conclusions, 'Final wording entered at submission.');
  assert.equal(c.reports[0].submittedBy, 'office');
  assert.equal(c.approval.actor, 'office');
  assert.equal(c.delivery, null);
  assert.throws(() => action(c, 'saveReport', edits), /stage/);
  assert.throws(() => action(c, 'close', { confirm: true }), /checklist/);
  assert.throws(
    () => action(c, 'deliver', { version: 1, recipient: 'Fictional bank', channel: 'Portal' }),
    /reference/,
  );
  const receipt = {
    version: 1,
    recipient: 'Fictional bank',
    channel: 'Portal',
    reference: 'DEMO-24',
  };
  c = action(c, 'deliver', receipt);
  assert.throws(() => action(c, 'deliver', receipt), /already/);
  c = action(c, 'close', { confirm: true });
  assert.equal(c.status, 'Closed');
  assert.equal(needsReportRequest(c), false);
});
test('an officer must retain access to the accepted exhibits and sources when submitting', () => {
  const c = drafted();
  assert.equal(
    action(c, 'submitReport', edits, 'office', {
      sources: { pages: [{ role: 'bank', source: { version: 2 } }] },
    }).status,
    'Submitted',
  );
  for (const [extra, message] of [
    [{ sources: { history: { unavailable: true } } }, /access/i],
    [{ attachments: photos.slice(1) }, /original exhibit/i],
  ])
    assert.throws(() => action(c, 'submitReport', edits, 'office', extra), message);
});
test('a delayed draft can be retried only by a responsible officer, without accepting a new document', () => {
  const c = accepted();
  assert.throws(() => action(c, 'retryDraft'), /two minutes/);
  const later = { time: new Date(Date.parse(c.reportRequest.time) + 121000).toISOString() };
  assert.throws(() => action(c, 'retryDraft', {}, 'field', later), /role/);
  const next = action(c, 'retryDraft', {}, 'office', later);
  assert.equal(next.reportRequest.submission, c.accepted);
  assert.equal(next.reportRequest.time, later.time);
  assert.deepEqual(next.submissions, c.submissions);
  assert.throws(() => action(drafted(), 'retryDraft', {}, 'office', later), /outstanding/);
});
test('editing an existing attached report preserves its old version and closed records never reenter drafting', () => {
  const legacy = drafted();
  delete legacy.reportRequest;
  delete legacy.reports[0].editable;
  legacy.reports[0].attachmentId = '44';
  const c = action(legacy, 'saveReport', edits);
  assert.equal(c.reports.length, 2);
  assert.deepEqual(legacy.reports[0], c.reports[0]);
  assert.equal(c.reports[1].attachmentId, '');
  assert.equal(c.reports[1].submission, 1);
  assert.throws(() => action(c, 'submitReport', edits), /version/);
  legacy.status = 'Closed';
  assert.equal(needsReportRequest(legacy), false);
  assert.throws(() => action(legacy, 'saveReport', edits), /closed/);
});
