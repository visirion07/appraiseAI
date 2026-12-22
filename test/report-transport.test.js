import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { sendReportChange } from '../ui/report-transfer.js';
import { restoreReportChange, stageReportPart } from '../src/report-transport.js';
import { makeService } from '../src/service.js';
import { fixture } from '../scripts/fixture.js';
import { config, intake } from './fixtures.js';

const ctx = { accountId: 'officer', projectId: '123', issueId: '42' };
const document = (text) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const save = (text, command = 'saveReport') => ({
  issueId: '42',
  revision: 12,
  command,
  args: { version: 3, document: document(text), checks: [true, false, false, true] },
});
function transport() {
  const calls = [],
    values = new Map(),
    changes = [];
  const storage = {
    async get(key) {
      return values.get(key);
    },
    async set(key, value, options) {
      assert.ok(Buffer.byteLength(JSON.stringify(value)) < 235000);
      assert.deepEqual(options.ttl, { value: 15, unit: 'MINUTES' });
      values.set(key, value);
    },
  };
  const invoke = async (name, payload) => {
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 500000);
    calls.push({ name, payload });
    if (name === 'stageReportPart') {
      const authorized = async (actual, p) => {
        assert.deepEqual(actual, ctx);
        assert.equal(p.version, 3);
      };
      await stageReportPart(ctx, payload, storage, authorized);
    } else changes.push(await restoreReportChange(ctx, payload, storage));
    return { ok: true, data: true };
  };
  return { calls, values, changes, storage, invoke };
}

test('small edits and unrelated actions keep their usual request, large Unicode saves take one compressed invocation', async () => {
  const api = transport(),
    small = save('नक्शा ₹12'),
    other = { issueId: '42', command: 'start' };
  await sendReportChange(api.invoke, 'change', small);
  await sendReportChange(api.invoke, 'change', other);
  const large = save('मंजिल ₹12 — plot reviewed. '.repeat(14500), 'sendForReview');
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 500000);
  await sendReportChange(api.invoke, 'change', large);
  assert.equal(api.calls[0].payload, small);
  assert.equal(api.calls[1].payload, other);
  assert.equal(api.calls.length, 3);
  assert.equal(api.calls[2].payload.args.document, undefined);
  assert.equal(api.calls[2].payload.args.documentTransfer.encoding, 'gzip');
  assert.deepEqual(api.changes, [small, other, large]);
});

test('a large compress-resistant report is staged by the officer and final submission retrieves that exact document', async () => {
  const api = transport(),
    payload = save('₹ assessment ' + randomBytes(680000).toString('base64'), 'submitReport');
  await sendReportChange(api.invoke, 'change', payload);
  assert.ok(api.calls.filter((i) => i.name === 'stageReportPart').length > 2);
  assert.deepEqual(api.changes, [payload]);
  const final = api.calls.at(-1).payload;
  assert.equal(final.args.documentTransfer.data, undefined);
  for (const alternate of [
    { ...ctx, accountId: 'field' },
    { ...ctx, projectId: '999' },
  ])
    await assert.rejects(
      restoreReportChange(alternate, final, api.storage),
      /missing|expired|incomplete/i,
    );
  await assert.rejects(
    restoreReportChange(ctx, { ...final, revision: 13 }, api.storage),
    /missing|expired|incomplete/i,
  );
  const [key, value] = [...api.values][0];
  api.values.set(key, (value.startsWith('a') ? 'b' : 'a') + value.slice(1));
  await assert.rejects(restoreReportChange(ctx, final, api.storage), /integrity|digest/i);
  api.values.delete(key);
  await assert.rejects(restoreReportChange(ctx, final, api.storage), /missing|expired|incomplete/i);
});

test('browsers without native gzip can save the same bounded UTF-8 rich document', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
  Object.defineProperty(globalThis, 'CompressionStream', { value: undefined, configurable: true });
  t.after(() => Object.defineProperty(globalThis, 'CompressionStream', descriptor));
  const api = transport();
  const payload = save('मूल्यांकन ₹1,20,000\n'.repeat(16000));
  await sendReportChange(api.invoke, 'change', payload);
  const end = api.calls.at(-1).payload.args.documentTransfer;
  assert.equal(end.encoding, 'utf8');
  assert.ok(end.count >= 2);
  assert.deepEqual(api.changes, [payload]);
});

test('large-document transfers fail before the case changes when a part is refused or the document is too large', async () => {
  const api = transport(),
    large = save(randomBytes(570000).toString('base64'));
  const refusal = { ok: false, message: 'Jira edit permission is required.' };
  const before = await sendReportChange(
    async (name, p) => {
      if (name === 'stageReportPart') return refusal;
      return api.invoke(name, p);
    },
    'change',
    large,
  );
  assert.equal(before, refusal);
  assert.equal(api.changes.length, 0);
  await assert.rejects(sendReportChange(api.invoke, 'change', save('₹'.repeat(400000))), /1 MiB/);
  assert.equal(api.calls.length, 0);
  await sendReportChange(api.invoke, 'change', large);
  const part = api.calls[0].payload;
  const noAccess = async () => {
    throw Error('Jira edit permission is required.');
  };
  const empty = transport();
  await assert.rejects(stageReportPart(ctx, part, empty.storage, noAccess), /permission/);
  assert.equal(empty.values.size, 0);
  await assert.rejects(
    stageReportPart(ctx, { ...part, index: 1000000 }, empty.storage, async () => true),
    /part|transfer/i,
  );
  assert.equal(empty.values.size, 0);
});

test('a declared small transfer cannot expand beyond 1 MiB or bypass the report command boundary', async () => {
  const api = transport(),
    compressed = gzipSync('x'.repeat(2 * 1024 * 1024));
  const contents = {
    encoding: 'gzip',
    bytes: 30,
    sha256: createHash('sha256').update(compressed).digest('hex'),
    data: compressed.toString('base64'),
  };
  const payload = save('text');
  delete payload.args.document;
  payload.args.documentTransfer = contents;
  await assert.rejects(restoreReportChange(ctx, payload, api.storage), /compressed|1 MiB|length/i);
  await assert.rejects(
    restoreReportChange(ctx, { ...payload, command: 'assign' }, api.storage),
    /report/i,
  );
  await assert.rejects(
    restoreReportChange(
      ctx,
      { ...payload, args: { ...payload.args, document: document('other copy') } },
      api.storage,
    ),
    /transfer|document/i,
  );
});

test('part staging checks officer assignment, actual Jira stage, accepted inspection, version and revision', async () => {
  const site = fixture(),
    row = site.createIssue('Working document with a large exhibit register');
  const scope = { issueId: row.id };
  const actor = (accountId) => ({ accountId, projectId: '20', issueId: row.id });
  const service = (accountId) => makeService(site.api(accountId), site.store);
  await site.store.write('config:20', 0, config);
  await service('office').enroll(actor('office'), { ...scope, intake });
  const key = 'case:20:' + row.id,
    initial = await site.store.read(key);
  const active = {
    ...initial.data,
    pending: null,
    fieldOwner: 'field',
    status: 'Report review',
    accepted: 1,
    reportRequest: { state: 'ready' },
    reports: [{ version: 3, submission: 1 }],
  };
  row.statusId = config.mapping['Report review'];
  row.assignee = active.officeOwner;
  await site.store.write(key, initial.revision, active);
  const args = { ...scope, revision: initial.revision + 1, version: 3 };
  assert.equal(await service('office').authorizeReportParts(actor('office'), args), true);
  await assert.rejects(
    service('field').authorizeReportParts(actor('field'), args),
    /reviewer|assigned/i,
  );
  await assert.rejects(
    service('office').authorizeReportParts(actor('office'), { ...args, revision: 0 }),
    /refresh/i,
  );
  await assert.rejects(
    service('office').authorizeReportParts(actor('office'), { ...args, version: 9 }),
    /version|draft/i,
  );
  row.statusId = config.mapping['Data collection'];
  await assert.rejects(
    service('office').authorizeReportParts(actor('office'), args),
    /Jira|reconcile/i,
  );
  active.status = 'Data collection';
  active.phase = 'Field report';
  row.assignee = active.fieldOwner;
  await site.store.write(key, args.revision, active);
  const fieldArgs = { ...args, revision: args.revision + 1 };
  assert.equal(await service('field').authorizeReportParts(actor('field'), fieldArgs), true);
  await assert.rejects(
    service('office').authorizeReportParts(actor('office'), fieldArgs),
    /assigned/,
  );
});
