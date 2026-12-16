import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readySnapshot } from '../src/ready-thread.js';
import { fixture } from '../scripts/fixture.js';
import { config } from './fixtures.js';
import { clearHeldMail, makeMailIntake, readMailProgress } from '../src/mail-intake.js';

const full =
  'Requester: Meridian\nApplicant: Example owner\nAddress: 7 Cedar Road\nProperty ID: P7\nProperty type: Independent house\nPurpose: Mortgage';
function inbox() {
  const { store } = fixture();
  const clock = Date.parse('2026-12-16T06:00:00Z');
  let time = clock;
  const threads = new Map(),
    rows = [],
    files = [],
    notes = [],
    cases = [],
    stamps = [],
    listCalls = [];
  const approved = (id, body = full, attachments = []) => ({
    id,
    receivedAt: '2024-01-01T00:00:00Z',
    subject: 'Request ' + id,
    from: 'Demo bank',
    body,
    attachments,
    ready: true,
  });
  const source = {
    async listReady(args) {
      listCalls.push(args);
      const all = [...threads.keys()];
      const offset = Number(args.pageToken || 0);
      const ids = all.slice(offset, offset + 4);
      return offset + 4 < all.length
        ? { ids, nextPageToken: String(offset + 4) }
        : { ids, nextPageToken: '', checkpoint: 'watermark-' + time };
    },
    async getReadyThread({ id, excludeMessageIds = [] }) {
      const found = (threads.get(id) || []).filter(
        (m) => m.ready && !m.done && !excludeMessageIds.includes(m.id),
      );
      const messages = found.slice(0, 6);
      return {
        id,
        eligible: Boolean(messages.length),
        more: found.length > messages.length,
        messages,
        messageIds: messages.map((m) => m.id),
        subject: messages[0]?.subject,
        from: messages[0]?.from,
        receivedAt: messages[0]?.receivedAt,
        body: messages.map((m) => m.body).join('\n'),
        attachments: messages.flatMap((m) =>
          m.attachments.map((a) => ({ ...a, sourceMessageId: m.id })),
        ),
      };
    },
    async getReadyAttachment({ id }) {
      return Buffer.from(id);
    },
    async markProcessing({ id, messageIds }) {
      stamps.push([...messageIds]);
      for (const m of threads.get(id)) if (m.ready && messageIds.includes(m.id)) m.done = true;
    },
  };
  const jira = {
    async createIssue(info) {
      const id = String(rows.length + 10);
      rows.push({ id, key: 'VAL-' + id, ...info });
      return { id, key: 'VAL-' + id };
    },
    async findIssue(_pid, marker) {
      return rows.find((r) => r.marker === marker) || null;
    },
    async inspect() {},
    async arrangeTriage() {},
    async inspectTarget() {},
    async upload(data) {
      files.push(data.descriptor.providerId);
      return String(100 + files.length);
    },
    async findAttachment({ descriptor }) {
      const i = files.indexOf(descriptor.providerId);
      return i < 0 ? null : String(101 + i);
    },
    async addFollowup(data) {
      const id = String(200 + notes.length);
      notes.push({ ...data, id });
      return id;
    },
    async findFollowup({ sourceReference }) {
      return notes.find((n) => n.sourceReference === sourceReference)?.id || null;
    },
  };
  const identity = {
    screen: async () => ({ state: 'new' }),
    bind: async ({ issueId, issueKey }) => ({ state: 'bound', issueId, issueKey }),
  };
  const worker = makeMailIntake({
    store,
    jira,
    identity,
    now: () => new Date(time),
    enroll: async (c) => {
      cases.push(c);
    },
  });
  const opts = {
    projectId: '20',
    provider: 'google',
    mailboxId: 'fixture',
    connectionId: 'generation',
    connectedAt: clock - 60000,
    ownerId: 'office',
    config,
    source,
    isActive: async () => true,
    maxMessages: 12,
    maxFiles: 8,
    budgetMs: 12000,
  };
  return {
    store,
    worker,
    jira,
    identity,
    source,
    opts,
    threads,
    rows,
    files,
    notes,
    cases,
    stamps,
    listCalls,
    approved,
    advance: () => {
      time += 60000;
    },
  };
}
const file = (id) => ({ id, name: id + '.txt', mime: 'text/plain', size: Buffer.byteLength(id) });

test('an old Ready thread opens one case from seven messages across two slices; untagged contents never reach Jira', async () => {
  const f = inbox();
  const parts = full.split('\n');
  f.threads.set('group', [
    ...parts.map((p, i) => f.approved('m' + i, p)),
    f.approved('extra', 'Please inspect the roof', [file('instruction')]),
    { ...f.approved('personal', 'PRIVATE UNTAGGED'), ready: false },
  ]);
  f.threads.set('untagged', [{ ...f.approved('private', 'PRIVATE UNTAGGED'), ready: false }]);
  await f.worker.poll(f.opts);
  assert.equal(f.rows.length, 1);
  assert.equal(f.cases.length, 1);
  assert.deepEqual(f.files, ['instruction']);
  assert.deepEqual(f.stamps, [['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'extra']]);
  assert.doesNotMatch(JSON.stringify(f.rows), /PRIVATE UNTAGGED/);
  const original = await f.worker.provenance('20', '10');
  assert.equal(original.threadId, 'group');
  assert.equal(original.messageIds.length, 7);
  assert.equal(original.attachments[0].originalName, 'instruction.txt');
});

test('a failed Processing stamp retries the exact same snapshot; a later tagged reply appends a single note and original', async () => {
  const f = inbox();
  f.threads.set('first', [f.approved('m1', full, [file('first')])]);
  const stamp = f.source.markProcessing;
  let fail = true;
  f.source.markProcessing = async (p) => {
    if (fail) {
      fail = false;
      throw Error('temporary stamp failure');
    }
    return stamp(p);
  };
  await f.worker.poll(f.opts);
  assert.equal(f.rows.length, 1);
  assert.equal(f.cases.length, 1);
  f.threads.get('first').push(f.approved('m2', 'Revised inspection time.', [file('second')]));
  for (let i = 0; i < 6; i++) {
    f.advance();
    await f.worker.poll(f.opts);
  }
  assert.equal(f.rows.length, 1);
  assert.equal(f.cases.length, 1);
  assert.deepEqual(f.files, ['first', 'second']);
  assert.equal(f.notes.length, 1);
  assert.deepEqual(f.stamps, [['m1'], ['m2']]);
  const mail = await f.worker.provenance('20', '10');
  assert.equal(mail.followups.length, 1);
  assert.deepEqual(mail.followups[0].messageIds, ['m2']);
  assert.equal(mail.followups[0].attachments[0].originalName, 'second.txt');
});

test('a confirmed duplicate thread can later append to its existing Jira target; an ambiguous match stays Ready', async () => {
  const f = inbox();
  f.identity.screen = async ({ intake }) =>
    intake.reference === 'D'
      ? { state: 'duplicate', issueId: '42', issueKey: 'VAL-42' }
      : { state: 'review', reason: 'Compare both requests.' };
  f.threads.set('duplicate', [f.approved('d1', full + '\nRequest reference: D')]);
  f.threads.set('hold', [f.approved('a1', full)]);
  await f.worker.poll(f.opts);
  assert.equal(f.rows.length, 0);
  assert.equal(f.cases.length, 0);
  assert.deepEqual(f.stamps, [['d1']]);
  f.threads.get('duplicate').push(f.approved('d2', 'Please note the access hours.'));
  f.advance();
  await f.worker.poll(f.opts);
  assert.equal(f.notes[0].issueId, '42');
  assert.equal(f.rows.length, 0);
  assert.equal(f.stamps.flat().includes('a1'), false);
  assert.equal((await readMailProgress(f.store, '20', 'generation')).held.length, 1);
});

test('a sustained backlog drains beyond five without dropping pages or checkpointing prior to durable handling', async () => {
  const f = inbox();
  for (let i = 0; i < 31; i++) f.threads.set('t' + i, [f.approved('m' + i)]);
  for (let i = 0; i < 20 && f.rows.length < 31; i++) {
    await f.worker.poll({ ...f.opts, maxMessages: 7 });
    f.advance();
  }
  assert.equal(f.rows.length, 31);
  assert.equal(new Set(f.stamps.flat()).size, 31);
  assert.equal(f.listCalls[0].after, f.opts.connectedAt - 300000);
  assert.ok(f.listCalls.some((c) => c.pageToken));
  assert.equal(new Set(f.rows.map((r) => r.marker)).size, 31);
});

function discoverOnce(f, pages) {
  let index = 0;
  f.source.listReady = async () => ({
    ids: pages[index++] || [],
    nextPageToken: '',
    checkpoint: String(index),
  });
}
async function polls(f, count = 1, changes = {}) {
  for (let i = 0; i < count; i++) {
    f.advance();
    await f.worker.poll({ ...f.opts, ...changes });
  }
}
test('withdrawing a single Ready message does not strand its approved sibling on an incremental provider', async () => {
  const f = inbox(),
    first = f.approved('a'),
    withdrawn = f.approved('b');
  f.threads.set('t', [first, withdrawn]);
  discoverOnce(f, [['t']]);
  let available = false;
  f.identity.screen = async () => {
    if (!available) throw Error('temporary');
    return { state: 'new' };
  };
  await polls(f);
  withdrawn.ready = false;
  available = true;
  await polls(f, 3);
  assert.deepEqual(f.stamps, [['a']]);
  assert.equal(f.rows.length, 1);
  assert.deepEqual((await f.worker.provenance('20', '10')).messageIds, ['a']);
});

test('a newer tag discovered behind a durable retry is processed after that retry commits', async () => {
  const f = inbox();
  f.threads.set('t', [f.approved('a')]);
  discoverOnce(f, [['t'], ['t']]);
  let available = false;
  f.identity.screen = async () => {
    if (!available) throw Error('temporary');
    return { state: 'new' };
  };
  await polls(f);
  f.threads.get('t').push(f.approved('b', 'Office correction'));
  await polls(f);
  available = true;
  await polls(f, 4);
  assert.equal(f.cases.length, 1);
  assert.equal(f.notes.length, 1);
  assert.deepEqual(f.stamps, [['a'], ['b']]);
});

test('a partial or weak request creates office triage, preserving explicitly unavailable originals', async () => {
  const f = inbox();
  f.threads.set('weak', [f.approved('m1', full, [file('unavailable')])]);
  f.identity.screen = async () => ({
    state: 'new',
    weak: true,
    reason: 'Confirm this request identity.',
  });
  f.source.getReadyAttachment = async () => {
    throw Object.assign(Error('Removed'), { status: 404 });
  };
  await polls(f);
  const mail = await f.worker.provenance('20', '10');
  assert.equal(f.rows.length, 1);
  assert.equal(f.cases.length, 0);
  assert.equal(mail.state, 'triage');
  assert.equal(mail.attachments[0].status, 'unavailable');
  assert.match(mail.reasons.join(' '), /identity/);
  assert.deepEqual(f.stamps, [['m1']]);
});

test('a lost create and an unrelated source outage do not starve another approved ticket', async () => {
  const f = inbox();
  for (const id of ['unconfirmed', 'unreadable', 'other']) f.threads.set(id, [f.approved(id)]);
  const create = f.jira.createIssue,
    read = f.source.getReadyThread;
  f.source.getReadyThread = async (args) => {
    if (args.id === 'unreadable') throw Error('Timeout');
    return read(args);
  };
  f.jira.createIssue = async (args) => {
    const result = await create(args);
    if (args.message.messageId === 'unconfirmed') throw Error('Response lost');
    return result;
  };
  const find = f.jira.findIssue;
  f.jira.findIssue = async () => null;
  discoverOnce(f, [['unconfirmed', 'unreadable', 'other']]);
  await polls(f, 2);
  const progress = await readMailProgress(f.store, '20', 'generation');
  assert.equal(progress.waiting.kind, 'issue');
  assert.deepEqual(f.stamps, [['other']]);
  assert.equal(f.rows.length, 2);
  await assert.rejects(
    f.worker.confirmAbsent({
      projectId: '20',
      connectionId: 'generation',
      marker: progress.waiting.marker,
      confirmationId: 'other',
      isActive: f.opts.isActive,
    }),
    /Refresh/,
  );
  f.jira.findIssue = find;
  await polls(f, 2);
  assert.equal(f.rows.length, 2);
  assert.deepEqual(f.stamps, [['other'], ['unconfirmed']]);
});

test('lost upload and comment acknowledgements reuse confirmed bytes and operation-bound Jira receipts', async () => {
  const f = inbox();
  f.threads.set('t', [f.approved('m1', full, [file('deed')])]);
  const upload = f.jira.upload;
  let fail = true;
  f.jira.upload = async (args) => {
    const result = await upload(args);
    if (fail) {
      fail = false;
      throw Error('lost upload acknowledgement');
    }
    return result;
  };
  const findFile = f.jira.findAttachment;
  let hideFile = true;
  f.jira.findAttachment = async (args) => (hideFile ? null : findFile(args));
  await polls(f, 2);
  let progress = await readMailProgress(f.store, '20', 'generation');
  assert.equal(progress.waiting.kind, 'attachment');
  assert.equal(progress.waiting.originalName, 'deed.txt');
  hideFile = false;
  const confirm = (waiting) =>
    f.worker.confirmAbsent({
      projectId: '20',
      connectionId: 'generation',
      ...waiting,
      isActive: f.opts.isActive,
    });
  await confirm(progress.waiting);
  await polls(f);
  assert.deepEqual(f.files, ['deed']);
  assert.equal(f.cases.length, 1);
  f.threads.get('t').push(f.approved('m2', 'Changed appointment.'));
  const add = f.jira.addFollowup;
  let failComment = true;
  f.jira.addFollowup = async (args) => {
    const id = await add(args);
    if (failComment) {
      failComment = false;
      throw Error('lost comment acknowledgement');
    }
    return id;
  };
  const findComment = f.jira.findFollowup;
  let hideComment = true;
  f.jira.findFollowup = async (args) => (hideComment ? null : findComment(args));
  await polls(f, 2);
  progress = await readMailProgress(f.store, '20', 'generation');
  assert.equal(progress.waiting.kind, 'comment');
  assert.match(progress.waiting.sourceReference, /^mail-followup-/);
  await assert.rejects(confirm({ ...progress.waiting, confirmationId: 'out-of-date' }), /Refresh/);
  hideComment = false;
  await confirm(progress.waiting);
  await polls(f, 2);
  assert.equal(f.notes.length, 1);
  assert.deepEqual(f.stamps, [['m1'], ['m2']]);
  assert.equal((await f.worker.provenance('20', '10')).followupCount, 1);
});

test('a definitively unsubmitted follow-up can retry only after confirming the specific missing comment', async () => {
  const f = inbox();
  f.threads.set('t', [f.approved('a')]);
  await polls(f);
  f.threads.get('t').push(f.approved('b', 'Access changed.'));
  const add = f.jira.addFollowup;
  let fail = true;
  f.jira.addFollowup = async (args) => {
    if (fail) {
      fail = false;
      throw Error('inconclusive');
    }
    return add(args);
  };
  await polls(f, 2);
  const { waiting } = await readMailProgress(f.store, '20', 'generation');
  assert.equal(waiting.kind, 'comment');
  assert.equal(f.notes.length, 0);
  await f.worker.confirmAbsent({
    projectId: '20',
    connectionId: 'generation',
    ...waiting,
    isActive: f.opts.isActive,
  });
  await polls(f);
  assert.equal(f.notes.length, 1);
  assert.deepEqual(f.stamps, [['a'], ['b']]);
});

test('revocation during a file download blocks subsequent Jira writes and concurrent polls share one lease', async () => {
  const f = inbox();
  f.threads.set('t', [f.approved('m', full, [file('p')])]);
  let active = true,
    ready,
    finish;
  f.opts.isActive = async () => active;
  const entered = new Promise((resolve) => {
      ready = resolve;
    }),
    resume = new Promise((resolve) => {
      finish = resolve;
    });
  f.source.getReadyAttachment = async () => {
    ready();
    await resume;
    return Buffer.from('p');
  };
  const first = f.worker.poll(f.opts);
  await entered;
  assert.equal((await f.worker.poll(f.opts)).status, 'busy');
  active = false;
  finish();
  assert.equal((await first).status, 'inactive');
  assert.equal(f.files.length, 0);
  assert.equal(f.cases.length, 0);
  assert.deepEqual(f.stamps, []);
  active = true;
  await polls(f, 2, { connectionId: 'replacement' });
  assert.equal(f.rows.length, 1);
  assert.deepEqual(f.files, ['p']);
  assert.deepEqual(f.stamps, [['m']]);
});

test('route-wide label changes propagate immediately from a committed stamp and resume on restore', async () => {
  const f = inbox();
  f.threads.set('first', [f.approved('m1')]);
  f.threads.set('next', [f.approved('m2')]);
  const mark = f.source.markProcessing;
  const changed = Object.assign(Error('restore labels'), { code: 'mail_tags_changed' });
  f.source.markProcessing = async () => {
    throw changed;
  };
  await assert.rejects(f.worker.poll(f.opts), { code: 'mail_tags_changed' });
  assert.equal(f.rows.length, 1);
  await assert.rejects(f.worker.poll(f.opts), { code: 'mail_tags_changed' });
  assert.equal(f.rows.length, 1);
  f.source.markProcessing = mark;
  await polls(f);
  assert.deepEqual(f.stamps, [['m1'], ['m2']]);
  assert.equal(f.cases.length, 2);
});

test('file budgets resume a single snapshot while unrelated approved work can finish', async () => {
  const f = inbox();
  f.threads.set('docs', [f.approved('a', full, ['one', 'two', 'three'].map(file))]);
  f.threads.set('other', [f.approved('b')]);
  discoverOnce(f, [['docs', 'other']]);
  await polls(f, 1, { maxFiles: 1 });
  assert.equal(f.files.length, 1);
  assert.deepEqual(f.stamps, [['b']]);
  await polls(f, 3, { maxFiles: 1 });
  assert.deepEqual(f.files, ['one', 'two', 'three']);
  assert.deepEqual(f.stamps, [['b'], ['a']]);
});

test('re-tagging an old enrolled native message links its original ticket before recording newly approved mail', async () => {
  const f = inbox();
  const digest = createHash('sha256')
    .update(JSON.stringify(['20', 'google', 'fixture', 'legacy']))
    .digest('hex');
  const key = 'mail-receipt:20:' + digest;
  await f.store.write(key, 0, {
    projectId: '20',
    provider: 'google',
    mailboxId: 'fixture',
    marker: 'appraise-mail-' + digest,
    messageId: 'legacy',
    issueId: '33',
    issueKey: 'VAL-33',
    state: 'enrolled',
    filePages: [],
    subject: 'Pre-upgrade valuation',
  });
  await f.store.write('mail-issue:20:33', 0, { ref: key });
  const old = f.approved('legacy', 'Sparse original');
  const reply = f.approved('reply', 'The appointment has changed.');
  f.threads.set('t', [old, reply]);
  discoverOnce(f, [['t']]);
  await polls(f, 3);
  assert.equal(f.rows.length, 0);
  assert.deepEqual(f.stamps, [['legacy'], ['reply']]);
  assert.equal(f.notes.length, 1);
  assert.equal(f.notes[0].issueId, '33');
  assert.equal(f.cases.length, 0);
  const original = await f.worker.provenance('20', '33');
  assert.equal(original.subject, 'Pre-upgrade valuation');
  assert.equal(original.followupCount, 1);
});

test('pending historical creates and conflicting historical targets stay held without a second ticket or stamp', async () => {
  const f = inbox();
  for (const [nativeId, fields] of [
    ['uncertain', { createAttempt: 'attempt', state: 'importing' }],
    ['first', { state: 'triage', issueId: '33', issueKey: 'VAL-33' }],
    ['second', { state: 'enrolled', issueId: '44', issueKey: 'VAL-44' }],
  ]) {
    const digest = createHash('sha256')
      .update(JSON.stringify(['20', 'google', 'fixture', nativeId]))
      .digest('hex');
    await f.store.write('mail-receipt:20:' + digest, 0, {
      projectId: '20',
      provider: 'google',
      mailboxId: 'fixture',
      messageId: nativeId,
      marker: 'appraise-mail-' + digest,
      ...fields,
    });
  }
  f.threads.set('old-attempt', [f.approved('uncertain')]);
  f.threads.set('two-old-cases', [f.approved('first'), f.approved('second')]);
  await polls(f);
  assert.equal(f.rows.length, 0);
  assert.deepEqual(f.stamps, []);
  assert.equal((await readMailProgress(f.store, '20', 'generation')).held.length, 2);
});

test('held mail keeps only the latest twenty approved subjects for each authorization and clears on disconnect', async () => {
  const f = inbox();
  f.identity.screen = async () => ({ state: 'review', reason: 'Potential earlier ticket' });
  for (let i = 0; i < 25; i++)
    f.threads.set('t' + i, [
      { ...f.approved('m' + i), receivedAt: new Date(1700000000000 + i * 1000).toISOString() },
    ]);
  await polls(f, 4);
  const details = await readMailProgress(f.store, '20', 'generation');
  assert.equal(details.held.length, 20);
  assert.equal(details.held[0].subject, 'Request m24');
  assert.ok(details.held.every((item) => !('body' in item)));
  await clearHeldMail(f.store, '20', 'generation');
  assert.deepEqual((await readMailProgress(f.store, '20', 'generation')).held, []);
  assert.equal(await readMailProgress(f.store, '20', 'another-grant'), null);
  assert.equal(f.rows.length, 0);
  assert.deepEqual(f.stamps, []);
});

test('partial source metadata and malformed duplicate responses cannot auto-enroll a request', async () => {
  const f = inbox();
  f.threads.set('truncated', [{ ...f.approved('m'), bodyTruncated: true }]);
  await polls(f);
  assert.equal(f.cases.length, 0);
  assert.equal((await f.worker.provenance('20', '10')).state, 'triage');
  f.threads.set('unknown', [f.approved('d')]);
  f.identity.screen = async () => ({ state: 'duplicate', issueId: 'bad', issueKey: 'other' });
  await polls(f);
  assert.equal(f.rows.length, 1);
  assert.deepEqual(f.stamps, [['m']]);
  assert.equal((await readMailProgress(f.store, '20', 'generation')).screening.stage, 'duplicates');
  await assert.rejects(f.worker.poll({ ...f.opts, source: { listMessages() {} } }), /Reconnect/);
});

test('more than one hundred approved native messages are explicitly triaged and the rest become linked follow-ups', async () => {
  const f = inbox();
  f.threads.set(
    'large',
    Array.from({ length: 103 }, (_, i) =>
      f.approved('wide-' + i, i === 0 ? full : 'Additional access instructions'),
    ),
  );
  discoverOnce(f, [['large']]);
  await polls(f, 4);
  assert.equal(f.rows.length, 1);
  assert.equal(f.cases.length, 0);
  assert.equal(new Set(f.stamps.flat()).size, 103);
  const mail = await f.worker.provenance('20', '10');
  assert.equal(mail.state, 'triage');
  assert.match(mail.reasons.join(' '), /More approved messages/);
  assert.equal(mail.followupCount, 1);
});

test('deadline inside a large provider thread ends at a completed slice and preserves the remaining native IDs', async () => {
  const f = inbox();
  f.threads.set(
    'thread',
    Array.from({ length: 12 }, (_, index) => f.approved('native-' + index)),
  );
  const snapshot = await readySnapshot(f.source, 'thread', f.opts.isActive, Date.now() - 1);
  assert.equal(snapshot.messageIds.length, 6);
  assert.equal(snapshot.more, true);
  assert.equal(snapshot.bodyTruncated, false);
});

test('a semantic match whose Jira target moved never receives the Processing tag', async () => {
  const f = inbox();
  f.threads.set('target', [f.approved('m')]);
  f.identity.screen = async () => ({ state: 'duplicate', issueId: '40', issueKey: 'VAL-40' });
  let relocated = true;
  f.jira.inspectTarget = async (project, id, key) => {
    assert.deepEqual([project, id, key], ['20', '40', 'VAL-40']);
    if (relocated) throw Error('Target moved');
  };
  discoverOnce(f, [['target']]);
  await polls(f, 2);
  assert.deepEqual(f.stamps, []);
  assert.equal(f.rows.length, 0);
  relocated = false;
  await polls(f);
  assert.deepEqual(f.stamps, [['m']]);
  assert.equal(f.cases.length, 0);
});

test('one-thread polling budgets alternate retried and newly discovered work', async () => {
  const f = inbox();
  f.threads.set('blocked', [f.approved('blocked')]);
  f.threads.set('known', [f.approved('known')]);
  const read = f.source.getReadyThread;
  f.source.getReadyThread = async (args) => {
    if (args.id === 'blocked') throw Error('mail outage');
    return read(args);
  };
  discoverOnce(f, [['blocked', 'known']]);
  await polls(f, 5, { maxMessages: 1 });
  assert.deepEqual(f.stamps, [['known']]);
  assert.equal(f.rows.length, 1);
});
