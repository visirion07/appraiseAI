import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from './fixtures.js';
import { parseMailIntake, readMailProgress, makeMailIntake } from '../src/mail-intake.js';

const formed = [
  'Requester: Meridian',
  'Applicant: Demo owner',
  'Property address: 42 Fictional Road',
  'Property ID: Jaipur / 42',
  'Property type: independent house',
  'Purpose: Mortgage',
].join('\n');
function fixture() {
  const start = Date.parse('2026-12-01T06:00:00Z');
  let timestamp = start + 60000;
  const records = new Map();
  const store = {
    async read(key) {
      return structuredClone(records.get(key));
    },
    async write(key, expected, data) {
      assert.equal(records.get(key)?.revision || 0, expected);
      records.set(key, { revision: expected + 1, data: structuredClone(data) });
    },
  };
  const messages = new Map();
  function message(id, body = formed, attachments = []) {
    const item = {
      id,
      receivedAt: new Date(start + 5000).toISOString(),
      from: 'Fictional Bank <bank@example.invalid>',
      body,
      subject: 'Valuation request',
      attachments,
    };
    messages.set(id, item);
    return item;
  }
  const source = {
    async listMessages() {
      return { ids: [...messages.keys()], nextPageToken: '' };
    },
    async getMessage({ id }) {
      return structuredClone(messages.get(id));
    },
    async getAttachment() {
      return Buffer.from('doc');
    },
  };
  const issued = new Map(),
    uploads = new Map(),
    enrollments = [];
  let nextIssue = 10;
  const jira = {
    async findIssue(project, marker) {
      return issued.get(marker)?.ref || null;
    },
    async createIssue(info) {
      assert.ok(!issued.has(info.marker));
      const id = String(nextIssue++);
      const ref = { id, key: 'VAL-' + id };
      issued.set(info.marker, { ref, info });
      return ref;
    },
    async inspect() {},
    async arrangeTriage(input) {
      assert.equal(input.statusId, config.mapping['New request']);
      await input.assertActive();
    },
    async findAttachment({ descriptor }) {
      return uploads.get(descriptor.providerId) || null;
    },
    async upload({ descriptor }) {
      assert.ok(!uploads.has(descriptor.providerId));
      const id = String(1000 + uploads.size);
      uploads.set(descriptor.providerId, id);
      return id;
    },
  };
  const options = {
    projectId: '20',
    connectionId: 'gen1',
    mailboxId: 'mbox1',
    provider: 'google',
    ownerId: 'office',
    connectedAt: start,
    folder: 'INBOX',
    config,
    source,
    isActive: async () => true,
  };
  const intake = makeMailIntake({
    store,
    jira,
    now: () => new Date(timestamp),
    async enroll(fields) {
      enrollments.push(fields);
    },
  });
  return {
    store,
    jira,
    source,
    options,
    intake,
    message,
    issued,
    uploads,
    enrollments,
    records,
    start,
    forward() {
      timestamp += 60000;
    },
  };
}
const file = (id) => ({ id, name: id + '.pdf', mime: 'application/pdf', size: 3 });

test('label extraction uses only the current request and never defaults absent fields or guesses a property type', () => {
  const incomplete = parseMailIntake(
    {
      receivedAt: '2026-12-01',
      body: 'Requester: Fictional\nApplicant: A\nApplicant: B\nProperty type: retail space\n> Property address: old\n-----Original Message-----\nPurpose: historical',
    },
    config,
  );
  assert.equal(incomplete.intake.bank, 'Fictional');
  assert.equal(incomplete.intake.source, 'Email');
  for (const key of ['applicant', 'address', 'type', 'purpose'])
    assert.equal(incomplete.intake[key], undefined);
  assert.match(incomplete.reasons.join(' '), /Confirm Applicant/);
  assert.match(incomplete.reasons.join(' '), /retail space/);
  const reply = parseMailIntake(
    {
      receivedAt: '2026-12-01',
      body: 'Please clarify the area.\nFrom: Bank\nSent: Yesterday\n' + formed,
    },
    config,
  );
  assert.equal(reply.intake.applicant, undefined);
  assert.deepEqual(parseMailIntake({ receivedAt: '2026-12-01', body: formed }, config).reasons, []);
  assert.equal(
    parseMailIntake({ receivedAt: '2026-12-01', body: formed + '\nBranch: Jaipur north' }, config)
      .intake.territory,
    '',
  );
  assert.equal(
    parseMailIntake(
      { receivedAt: '2026-12-01', body: formed + '\nInspection territory: Jaipur north' },
      config,
    ).intake.territory,
    'Jaipur north',
  );
  assert.match(
    parseMailIntake(
      { receivedAt: '2026-12-01', body: formed + '\nDue date: 1999-01-01' },
      config,
    ).reasons.join(' '),
    /Due date/,
  );
});

test('a qualified email creates an assigned Jira case, imports originals, enrolls once, and replays by mailbox identity', async () => {
  const f = fixture();
  f.message('one', formed, [file('plan')]);
  assert.deepEqual(await f.intake.poll(f.options), { status: 'complete', processed: 1 });
  assert.equal(f.issued.size, 1);
  assert.equal(f.issued.values().next().value.info.ownerId, 'office');
  assert.equal(f.enrollments.length, 1);
  assert.equal(f.enrollments[0].intake.type, 'Independent house');
  const p = await f.intake.provenance('20', '10');
  assert.equal(p.state, 'enrolled');
  assert.equal(p.from, 'Fictional Bank <bank@example.invalid>');
  assert.equal(p.messageId, 'one');
  assert.equal(p.attachments[0].providerId, 'plan');
  assert.equal(p.attachments[0].jiraAttachmentId, '1000');
  assert.equal(p.attachments[0].originalName, 'plan.pdf');
  assert.equal(await f.intake.provenance('21', '10'), null);
  await f.intake.poll({ ...f.options, connectionId: 'replay' });
  assert.equal(f.issued.size, 1);
  assert.equal(f.enrollments.length, 1);
  assert.equal(f.uploads.size, 1);
});

test('unstructured or oversized originals reach the office with partial intake and explicit provenance', async () => {
  const f = fixture();
  f.message('one', 'Applicant: Demo owner', [{ ...file('big'), size: 11000000 }, file('deed')]);
  await f.intake.poll(f.options);
  const p = await f.intake.provenance('20', '10');
  assert.equal(p.state, 'triage');
  assert.equal(p.intake.bank, undefined);
  assert.equal(p.intake.applicant, 'Demo owner');
  assert.equal(p.attachments[0].status, 'unavailable');
  assert.match(p.attachments[0].reason, /10 MiB/);
  assert.equal(p.attachments[1].status, 'imported');
  assert.equal(f.enrollments.length, 0);
  await f.store.write('case:20:10', 0, { status: 'New request' });
  assert.equal((await f.intake.provenance('20', '10')).state, 'enrolled');
});

test('lost create response waits for Jira search indexing, then adopts the original ticket', async () => {
  const f = fixture();
  f.message('one');
  const create = f.jira.createIssue;
  f.jira.createIssue = async (info) => {
    await create(info);
    throw Error('connection closed');
  };
  await assert.rejects(f.intake.poll(f.options), /connection closed/);
  const find = f.jira.findIssue;
  f.jira.findIssue = async () => null;
  assert.equal((await f.intake.poll(f.options)).status, 'waiting');
  const state = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(state.cursor, new Date(f.start).toISOString());
  assert.match(state.waiting.marker, /^appraise-mail-/);
  f.jira.findIssue = find;
  assert.equal((await f.intake.poll(f.options)).status, 'complete');
  assert.equal(f.issued.size, 1);
  assert.equal(f.enrollments.length, 1);
});

test('an attachment upload with a lost response is reconciled without a second upload', async () => {
  const f = fixture();
  f.message('one', formed, [file('deed')]);
  const upload = f.jira.upload;
  f.jira.upload = async (info) => {
    await upload(info);
    throw Error('response lost');
  };
  await assert.rejects(f.intake.poll(f.options), /response lost/);
  assert.equal((await f.intake.provenance('20', '10')).state, 'importing');
  await f.intake.poll(f.options);
  assert.equal(f.uploads.size, 1);
  assert.equal(f.enrollments.length, 1);
  assert.equal((await f.intake.provenance('20', '10')).attachments[0].jiraAttachmentId, '1000');
});

test('a definitive creation denial can be retried, a missing original stays visible, and retry uses the fixed window', async () => {
  const f = fixture();
  f.message('one', formed, [file('deed')]);
  const create = f.jira.createIssue;
  f.jira.createIssue = async () => {
    throw Object.assign(Error('403'), { definitiveRejection: true });
  };
  await assert.rejects(f.intake.poll(f.options), /403/);
  assert.equal(
    (await readMailProgress(f.store, '20', 'gen1')).cursor,
    new Date(f.start).toISOString(),
  );
  f.jira.createIssue = create;
  f.source.getAttachment = async () => {
    throw Object.assign(Error('gone'), { status: 404 });
  };
  f.forward();
  await f.intake.poll(f.options);
  const p = await f.intake.provenance('20', '10');
  assert.equal(p.state, 'triage');
  assert.equal(p.attachments[0].status, 'unavailable');
  assert.equal(
    (await readMailProgress(f.store, '20', 'gen1')).cursor,
    new Date(f.start + 60000).toISOString(),
  );
});

test('bounded processing resumes inside a provider page and after an attachment batch, without advancing past outstanding originals', async () => {
  const f = fixture();
  for (let i = 0; i < 7; i++)
    f.message(String(i), formed, i ? [] : Array.from({ length: 6 }, (_, j) => file('doc' + j)));
  const windows = [];
  f.source.listMessages = async ({ after, before, pageToken }) => {
    windows.push([after, before, pageToken]);
    return pageToken
      ? { ids: ['6'], nextPageToken: '' }
      : { ids: ['0', '1', '2', '3', '4', '5'], nextPageToken: 'second' };
  };
  assert.equal((await f.intake.poll(f.options)).status, 'progress');
  assert.equal(f.uploads.size, 4);
  assert.equal(f.enrollments.length, 0);
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push((await f.intake.poll(f.options)).status);
  assert.deepEqual(runs, ['progress', 'progress', 'complete']);
  assert.equal(f.uploads.size, 6);
  assert.equal(f.enrollments.length, 7);
  assert.deepEqual(windows, [
    [f.start, f.start + 60000, ''],
    [f.start, f.start + 60000, 'second'],
  ]);
});

test('revocation during a provider download stops the next Jira side effect and concurrent polling shares one lease', async () => {
  const f = fixture();
  f.message('a', formed, [file('p')]);
  let active = true,
    release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const wait = new Promise((resolve) => {
    f.source.getAttachment = async () => {
      resolve();
      await gate;
      active = false;
      return Buffer.from('doc');
    };
  });
  f.options.isActive = async () => active;
  const first = f.intake.poll(f.options);
  await wait;
  assert.equal((await f.intake.poll(f.options)).status, 'busy');
  release();
  assert.equal((await first).status, 'inactive');
  assert.equal(f.issued.size, 1);
  assert.equal(f.uploads.size, 0);
  assert.equal(f.enrollments.length, 0);
  assert.equal((await f.intake.poll(f.options)).status, 'inactive');
});

test('an exact local window excludes the rounded Gmail edge and a missing message is surfaced for triage', async () => {
  const f = fixture();
  const edge = f.message('edge');
  edge.receivedAt = new Date(f.start + 60000).toISOString();
  f.message('missing');
  const get = f.source.getMessage;
  f.source.getMessage = async (args) => {
    if (args.id === 'missing') throw Object.assign(Error('gone'), { status: 404 });
    return get(args);
  };
  await f.intake.poll(f.options);
  assert.equal(f.issued.size, 1);
  assert.equal((await f.intake.provenance('20', '10')).state, 'triage');
  f.forward();
  await f.intake.poll(f.options);
  assert.equal(f.issued.size, 2);
  assert.equal(f.enrollments.length, 1);
});

test('a replacement grant resumes the same mailbox and folder, including an older partial import', async () => {
  const f = fixture();
  f.message(
    'old',
    formed,
    Array.from({ length: 5 }, (_, i) => file('a' + i)),
  );
  await f.intake.poll(f.options);
  assert.equal(f.uploads.size, 4);
  const options = { ...f.options, connectionId: 'new-grant', connectedAt: f.start + 60000 };
  f.forward();
  assert.equal((await f.intake.poll(options)).status, 'complete');
  assert.equal(f.issued.size, 1);
  assert.equal(f.uploads.size, 5);
  assert.equal(f.enrollments.length, 1);
  assert.equal(
    (await readMailProgress(f.store, '20', 'new-grant')).cursor,
    new Date(f.start + 60000).toISOString(),
  );
  await f.intake.poll({ ...options, connectionId: 'other-folder', folder: 'different' });
  assert.equal(f.issued.size, 1);
});

test('office-confirmed recovery is bound to a particular attempted Jira operation and rechecks the actual destination', async () => {
  const f = fixture();
  f.message('lost');
  const create = f.jira.createIssue;
  f.jira.createIssue = async () => {
    throw Error('did not reach Jira');
  };
  await assert.rejects(f.intake.poll(f.options), /reach Jira/);
  assert.equal((await f.intake.poll(f.options)).status, 'waiting');
  const { waiting } = await readMailProgress(f.store, '20', 'gen1');
  const context = {
    projectId: '20',
    connectionId: 'gen1',
    marker: waiting.marker,
    isActive: async () => true,
  };
  await assert.rejects(f.intake.confirmAbsent({ ...context, confirmationId: 'old' }), /Refresh/);
  await f.intake.confirmAbsent({ ...context, confirmationId: waiting.confirmationId });
  f.jira.createIssue = create;
  await f.intake.poll(f.options);
  assert.equal(f.issued.size, 1);
  await assert.rejects(
    f.intake.confirmAbsent({ ...context, confirmationId: waiting.confirmationId }),
    /Refresh/,
  );
});

test('an expired provider page token replays the fixed time window and deduplicates already imported originals', async () => {
  const f = fixture();
  f.message('a', formed, [file('p')]);
  f.message('b');
  let expire = true;
  f.source.listMessages = async ({ pageToken }) => {
    if (!pageToken) return { ids: ['a'], nextPageToken: 'next' };
    if (expire) {
      expire = false;
      throw Object.assign(Error('expired cursor'), { status: 410 });
    }
    return { ids: ['b'], nextPageToken: '' };
  };
  for (let i = 0; i < 4; i++) await f.intake.poll(f.options);
  assert.equal(f.issued.size, 2);
  assert.equal(f.uploads.size, 1);
  assert.equal(f.enrollments.length, 2);
});

test('a delayed unclassified import retains a valuation already opened manually on its ticket', async () => {
  const f = fixture();
  f.message(
    'old',
    'Applicant: Demo owner',
    Array.from({ length: 5 }, (_, i) => file('a' + i)),
  );
  await f.intake.poll(f.options);
  await f.store.write('case:20:10', 0, { status: 'Assigned' });
  f.jira.arrangeTriage = async () => {
    throw Error('manual workflow must retain its stage');
  };
  await f.intake.poll(f.options);
  assert.equal((await f.intake.provenance('20', '10')).state, 'enrolled');
});

test('tagged Gmail intake admits only a verified delivery and never creates a triage ticket when the recipient is unavailable', async () => {
  const f = fixture();
  const folder = 'to:office+valuations@example.invalid';
  const outcomes = ['mismatch', 'unknown', '404', '413', '422', 'confirmed'];
  for (const id of outcomes) f.message(id, formed, [file(id)]);
  const get = f.source.getMessage;
  f.source.getMessage = async ({ id, folder: selected }) => {
    assert.equal(selected, folder);
    if (/^\d+$/.test(id)) throw Object.assign(Error('unavailable'), { status: Number(id) });
    const value = await get({ id });
    if (id === 'mismatch') return { id, eligible: false };
    if (id === 'confirmed') return { ...value, eligible: true };
    return value;
  };
  const options = { ...f.options, folder };
  assert.equal((await f.intake.poll(options)).status, 'progress');
  assert.equal((await f.intake.poll(options)).status, 'complete');
  assert.equal(f.issued.size, 1);
  assert.equal(f.uploads.size, 1);
  assert.equal(f.enrollments.length, 1);
  assert.equal((await f.intake.provenance('20', '10')).messageId, 'confirmed');
  const receipts = [...f.records.values()].filter((row) => row.data.marker && row.data.messageId);
  assert.deepEqual(
    receipts.map((row) => row.data.messageId),
    ['confirmed'],
  );
});

test('an unfinished receipt can resume under a different alias only after verified recipient evidence for that alias', async () => {
  const f = fixture();
  f.message('one', formed, [file('a'), file('b')]);
  assert.equal((await f.intake.poll({ ...f.options, maxFiles: 1 })).status, 'progress');
  assert.equal(f.uploads.size, 1);
  const original = f.source.getMessage;
  f.source.getMessage = async ({ id, folder }) =>
    folder === 'to:office+target@example.invalid'
      ? { ...(await original({ id })), eligible: true }
      : { id, eligible: false };
  const excluded = {
    ...f.options,
    folder: 'to:office+other@example.invalid',
    connectionId: 'other',
  };
  await f.intake.poll(excluded);
  assert.equal(f.uploads.size, 1);
  assert.equal(f.enrollments.length, 0);
  await f.intake.poll({
    ...f.options,
    folder: 'to:office+target@example.invalid',
    connectionId: 'target',
  });
  assert.equal(f.issued.size, 1);
  assert.equal(f.uploads.size, 2);
  assert.equal(f.enrollments.length, 1);
});

test('manual polls can complete one message or file per invocation and retain the page cursor', async () => {
  const f = fixture();
  f.message('first', formed, [file('a'), file('b')]);
  f.message('second');
  const options = { ...f.options, maxFiles: 1, maxMessages: 1 };
  assert.deepEqual(await f.intake.poll(options), { status: 'progress', processed: 0 });
  assert.equal(f.uploads.size, 1);
  assert.deepEqual(await f.intake.poll(options), { status: 'progress', processed: 1 });
  assert.equal(f.enrollments.length, 1);
  assert.deepEqual(await f.intake.poll(options), { status: 'complete', processed: 1 });
  assert.equal(f.enrollments.length, 2);
});
