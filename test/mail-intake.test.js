import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from './fixtures.js';
import {
  clearHeldMail,
  parseMailIntake,
  readMailProgress,
  readMailSummary,
  makeMailIntake,
} from '../src/mail-intake.js';

const formed = [
  'Requester: Meridian',
  'Applicant: Demo owner',
  'Property address: 42 Fictional Road',
  'Property ID: Jaipur / 42',
  'Property type: independent house',
  'Purpose: Mortgage',
].join('\n');
function fixture(overrides = {}) {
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
    screen: async () => ({ status: 'valuation' }),
    identity: {
      screen: async () => ({ state: 'new' }),
      bind: async ({ issueId, issueKey }) => ({ state: 'bound', issueId, issueKey }),
    },
    ...overrides,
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
const bind = async ({ issueId, issueKey }) => ({ state: 'bound', issueId, issueKey });

test('literal Rovo fields complete a prose request; quoted, unsupported and conflicting facts remain missing', () => {
  const message = {
    receivedAt: '2026-12-01',
    subject: 'Mortgage valuation of an Independent house',
    body: 'Meridian requests a valuation for Devan at 14 Pine Road, parcel J42.\n> Requester: Historic Bank',
  };
  const intake = {
    bank: 'Meridian',
    applicant: 'Devan',
    address: '14 Pine Road',
    propertyId: 'J42',
    type: 'Independent house',
    purpose: 'Mortgage',
    territory: 'Northern region',
    source: 'Phone',
  };
  const complete = parseMailIntake(message, config, intake);
  assert.deepEqual(complete.reasons, []);
  assert.equal(complete.intake.type, 'Independent house');
  assert.equal(complete.intake.source, 'Email');
  assert.equal(complete.intake.territory, '');
  const date = '2026-12-07';
  const dated = (prose) =>
    parseMailIntake({ ...message, body: prose + '\n' + message.body }, config, {
      ...intake,
      effectiveDate: date,
    }).intake.effectiveDate;
  assert.equal(dated('Please value the property as of ' + date + '.'), date);
  assert.equal(dated('Deliver the report by ' + date + '.'), '');
  assert.equal(dated('> Effective valuation date: ' + date), '');
  const conflict = parseMailIntake(
    { ...message, body: 'Requester: Other Bank\n' + message.body },
    config,
    { ...intake, propertyId: '42', address: 'Historic Bank' },
  );
  for (const key of ['bank', 'propertyId', 'address'])
    assert.equal(conflict.intake[key], undefined);
  assert.match(conflict.reasons.join(' '), /Confirm Requester/);
  assert.match(conflict.reasons.join(' '), /Property identifier/);
  const historical = parseMailIntake(
    {
      ...message,
      body: 'Please see prior correspondence.\nFrom: X\nSent: Monday\n' + message.body,
    },
    config,
    intake,
  );
  assert.equal(historical.intake.applicant, undefined);
});

test('irrelevant and uncertain mail has no Jira or original, while a waiting Rovo job lets the rest of its page proceed', async () => {
  let ready = false;
  const screened = [];
  const f = fixture({
    screen: async (input) => {
      screened.push(input);
      if (input.subject === 'Pending') return { status: ready ? 'valuation' : 'pending' };
      return {
        status:
          input.subject === 'Private newsletter'
            ? 'irrelevant'
            : input.subject === 'Unknown intent'
              ? 'uncertain'
              : 'valuation',
      };
    },
  });
  for (const [id, subject, body] of [
    ['p', 'Pending', 'Applicant: Demo owner'],
    ['i', 'Private newsletter', 'Personal mailing body'],
    ['u', 'Unknown intent', 'Check the agenda'],
    ['v', 'New appraisal', formed],
  ])
    f.message(id, body, [file(id)]).subject = subject;
  assert.equal((await f.intake.poll(f.options)).status, 'screening');
  let progress = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(progress.screening.stage, 'rovo');
  assert.equal(progress.waiting, null);
  assert.deepEqual(progress.outcomes, { irrelevant: 1, uncertain: 1, enrolled: 1 });
  assert.deepEqual([...f.uploads.keys()], ['v']);
  assert.equal(f.issued.size, 1);
  assert.ok(
    screened.every((x) => x.connectionId === 'gen1' && x.marker.startsWith('appraise-mail-')),
  );
  assert.doesNotMatch(
    JSON.stringify([...f.records.values()]),
    /Private newsletter|Personal mailing body|Unknown intent|Check the agenda/,
  );
  ready = true;
  assert.equal((await f.intake.poll(f.options)).status, 'complete');
  progress = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(progress.screening, null);
  assert.equal(progress.outcomes.triage, 1);
  assert.equal(f.issued.size, 2);
  assert.equal(f.enrollments.length, 1);
});

test('missing, failed or malformed screening and duplicate adapters always hold the ticket', async () => {
  for (const overrides of [
    { screen: undefined },
    {
      screen: async () => {
        throw Error('temporarily unavailable');
      },
    },
    { screen: async () => ({ status: 'yes' }) },
    { screen: async () => ({ status: 'valuation', intake: ['bad'] }) },
    { identity: undefined },
    { identity: { bind, screen: async () => ({ state: 'new', weak: 'false' }) } },
    {
      identity: {
        bind,
        screen: async () => {
          throw Error('unavailable historical index');
        },
      },
    },
  ]) {
    const f = fixture(overrides);
    f.message('candidate', formed, [file('plan')]);
    assert.equal((await f.intake.poll(f.options)).status, 'screening');
    assert.equal((await readMailProgress(f.store, '20', 'gen1')).waiting, null);
    assert.equal(f.issued.size, 0);
    assert.equal(f.uploads.size, 0);
    assert.equal(f.enrollments.length, 0);
  }
});

test('a linked or possible duplicate has no second ticket; a weak unmatched valuation is office triage', async () => {
  let ready = false;
  const f = fixture({
    identity: {
      bind,
      screen: async ({ intake }) => {
        if (intake.reference === 'D')
          return ready
            ? { state: 'duplicate', issueId: '85', issueKey: 'VAL-85' }
            : { state: 'pending' };
        if (intake.reference === 'A')
          return { state: 'review', reason: 'Check two possible requests.' };
        return {
          state: 'new',
          weak: true,
          reason: 'Confirm the identity before opening the case.',
        };
      },
    },
  });
  for (const ref of ['D', 'A', 'W'])
    f.message(ref, formed + '\nRequest reference: ' + ref, [file(ref)]);
  assert.equal((await f.intake.poll(f.options)).status, 'screening');
  let progress = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(progress.screening.stage, 'duplicates');
  assert.deepEqual(progress.outcomes, { review: 1, triage: 1 });
  assert.deepEqual([...f.uploads.keys()], ['W']);
  ready = true;
  assert.equal((await f.intake.poll(f.options)).status, 'complete');
  progress = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(progress.lastDecision.state, 'duplicate');
  assert.equal(progress.lastDecision.issueKey, 'VAL-85');
  assert.equal(f.issued.size, 1);
  assert.equal(f.enrollments.length, 0);
  const duplicate = [...f.records.values()].map((r) => r.data).find((r) => r.state === 'duplicate');
  assert.equal(duplicate.existingIssueId, '85');
  assert.equal(duplicate.intake, undefined);
  assert.equal(duplicate.filePages, undefined);
});

test('revocation after a positive decision stops Jira writes and a new grant screens existing unfinished imports again', async () => {
  let active = true;
  const stale = fixture({
    screen: async () => {
      active = false;
      return { status: 'valuation' };
    },
  });
  stale.options.isActive = async () => active;
  stale.message('one');
  assert.equal((await stale.intake.poll(stale.options)).status, 'inactive');
  assert.equal(stale.issued.size, 0);
  const f = fixture({
    screen: async ({ connectionId }) => ({
      status: connectionId === 'gen1' ? 'valuation' : 'uncertain',
    }),
  });
  f.message('old', formed, [file('first'), file('second')]);
  assert.equal((await f.intake.poll({ ...f.options, maxFiles: 1 })).status, 'progress');
  const prior = [...f.records.entries()].find(([, r]) => r.data.messageId === 'old');
  // An interrupted original from an earlier app release has no bound positive screen.
  delete prior[1].data.screenedWith;
  assert.equal(
    (await f.intake.poll({ ...f.options, connectionId: 'new-grant' })).status,
    'complete',
  );
  assert.equal(f.issued.size, 1);
  assert.deepEqual([...f.uploads.keys()], ['first']);
  assert.equal(f.enrollments.length, 0);
  const legacy = await f.intake.provenance('20', '10');
  assert.equal(legacy.state, 'held');
  assert.equal(legacy.screeningDecision, 'uncertain');
  assert.equal(legacy.subject, '');
  assert.equal(legacy.guard, undefined);
  const summary = await readMailSummary(f.store, '20', '10');
  assert.equal(summary.guard.key, prior[0]);
  assert.equal(summary.guard.expected, (await f.store.read(prior[0])).revision);
  assert.equal(summary.screeningDecision, 'uncertain');
  assert.match(legacy.reasons.join(' '), /could not be confirmed/);
});

test('the admin review list keeps the newest 20 verified valuation subjects for this grant and purges them on disconnect', async () => {
  const f = fixture({
    identity: {
      bind,
      screen: async () => ({
        state: 'review',
        reason: 'Check the engagement.',
        issueKey: 'VAL-91',
      }),
    },
  });
  for (let i = 1; i <= 23; i++) {
    const item = f.message('item' + i, formed + '\nPrivate body details.');
    item.subject = 'Potential repeat ' + i;
    item.receivedAt = new Date(f.start + i * 1000).toISOString();
  }
  // A stopped process may have recorded a held subject before it finalized the compact receipt.
  const write = f.store.write;
  let stopped = false;
  f.store.write = async (key, ...args) => {
    if (!stopped && key.startsWith('mail-receipt:') && args[1]?.state === 'review') {
      stopped = true;
      throw Error('worker interrupted');
    }
    return write(key, ...args);
  };
  await assert.rejects(f.intake.poll(f.options), /interrupted/);
  assert.equal((await readMailProgress(f.store, '20', 'gen1')).held.length, 1);
  for (let n = 0; n < 5; n++) await f.intake.poll(f.options);
  const { held } = await readMailProgress(f.store, '20', 'gen1');
  assert.equal(held.length, 20);
  assert.equal(new Set(held.map((entry) => entry.marker)).size, 20);
  assert.deepEqual(
    held.map((entry) => entry.subject),
    Array.from({ length: 20 }, (_, i) => 'Potential repeat ' + (23 - i)),
  );
  assert.deepEqual(Object.keys(held[0]).sort(), [
    'issueKey',
    'marker',
    'reason',
    'receivedAt',
    'subject',
  ]);
  assert.equal(held[0].issueKey, 'VAL-91');
  assert.doesNotMatch(JSON.stringify([...f.records.values()]), /Private body details/);
  assert.equal(f.issued.size, 0);
  f.forward();
  const next = { ...f.options, connectionId: 'new-grant' };
  await f.intake.poll(next);
  assert.deepEqual((await readMailProgress(f.store, '20', 'new-grant')).held, []);
  await clearHeldMail(f.store, '20', 'gen1');
  await clearHeldMail(f.store, '20', 'gen1');
  assert.deepEqual((await readMailProgress(f.store, '20', 'gen1')).held, []);
  assert.doesNotMatch(JSON.stringify([...f.records.values()]), /Potential repeat/);
});

test('a positive-looking clipped snippet never authorizes a ticket or leaks its subject into the review list', async () => {
  let called = false;
  const f = fixture({
    screen: async () => {
      called = true;
      return { status: 'valuation' };
    },
  });
  const item = f.message('clipped', formed, [file('original')]);
  item.bodyTruncated = true;
  item.subject = 'Please value this property for a mortgage';
  await f.intake.poll(f.options);
  assert.equal(called, false);
  assert.equal(f.issued.size, 0);
  assert.equal(f.uploads.size, 0);
  assert.equal(f.enrollments.length, 0);
  assert.deepEqual((await readMailProgress(f.store, '20', 'gen1')).held, []);
  assert.doesNotMatch(JSON.stringify([...f.records.values()]), /Please value this property/);
});

test('an interrupted review-list write cannot restore a subject after its authorization is cleared', async () => {
  const f = fixture({ identity: { bind, screen: async () => ({ state: 'review' }) } });
  f.message('legacy').subject = 'Removal race subject';
  let active = true,
    reached,
    finish;
  f.options.isActive = async () => active;
  const atWrite = new Promise((resolve) => {
    reached = resolve;
  });
  const hold = new Promise((resolve) => {
    finish = resolve;
  });
  const write = f.store.write;
  f.store.write = async (key, revision, data) => {
    if (key.startsWith('mail-connection:') && data.held?.length) {
      reached();
      await hold;
    }
    return write(key, revision, data);
  };
  const poll = f.intake.poll(f.options);
  await atWrite;
  active = false;
  await clearHeldMail(f.store, '20', 'gen1');
  finish();
  assert.equal((await poll).status, 'inactive');
  assert.deepEqual((await readMailProgress(f.store, '20', 'gen1')).held, []);
  assert.doesNotMatch(JSON.stringify([...f.records.values()]), /Removal race subject/);
});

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

test('a lost Jira create response is reconciled before a changed alias can skip the old ticket', async () => {
  const f = fixture();
  f.message('moved', formed, [file('deed')]).eligible = true;
  const create = f.jira.createIssue;
  f.jira.createIssue = async (input) => {
    await create(input);
    throw Error('lost response');
  };
  await assert.rejects(f.intake.poll(f.options), /lost response/);
  f.source.getMessage = async ({ id }) => ({ id, eligible: false });
  const find = f.jira.findIssue;
  f.jira.findIssue = async () => null;
  const changed = {
    ...f.options,
    folder: 'to:office+second@example.invalid',
    connectionId: 'gen2',
  };
  assert.equal((await f.intake.poll(changed)).status, 'waiting');
  f.jira.findIssue = find;
  assert.equal((await f.intake.poll(changed)).status, 'complete');
  const recovered = await f.intake.provenance('20', '10');
  assert.equal(recovered.state, 'held');
  assert.equal(recovered.screeningDecision, 'uncertain');
  assert.equal(f.issued.size, 1);
  assert.equal(f.uploads.size, 0);
  assert.equal(f.enrollments.length, 0);
});

test('loss of an original after its identity claim releases only the fenced no-POST receipt', async () => {
  let reserved = false,
    release;
  const f = fixture({
    identity: {
      bind,
      screen: async () => {
        reserved = true;
        return { state: 'new', reservation: 4 };
      },
      reservation: async () => (reserved ? 4 : null),
      release: async (args) => {
        release = args;
        reserved = false;
        return true;
      },
    },
  });
  f.message('candidate', formed).eligible = true;
  const write = f.store.write;
  let crash = true;
  f.store.write = async (key, rev, data) => {
    if (crash && key.startsWith('mail-receipt:') && data.filePages) {
      crash = false;
      throw Error('stored claim only');
    }
    return write(key, rev, data);
  };
  await assert.rejects(f.intake.poll(f.options), /stored claim/);
  assert.equal(reserved, true);
  f.source.getMessage = async ({ id }) => ({ id, eligible: false });
  assert.equal((await f.intake.poll(f.options)).status, 'complete');
  assert.equal(reserved, false);
  assert.equal(release.reservation, 4);
  const stored = await f.store.read(release.receiptGuard.key);
  assert.equal(stored.revision, release.receiptGuard.expected);
  assert.equal(stored.data.createAttempt, undefined);
  assert.equal(stored.data.issueId, undefined);
  assert.equal(f.issued.size, 0);
});

test('a superseded request reservation fences a prepared worker before its Jira POST', async () => {
  const f = fixture({
    identity: {
      bind,
      screen: async () => ({ state: 'new', reservation: 4 }),
      reservation: async () => null,
    },
  });
  f.message('candidate');
  assert.equal((await f.intake.poll(f.options)).status, 'screening');
  assert.equal(f.issued.size, 0);
  const stored = [...f.records.values()].find((r) => r.data.messageId === 'candidate');
  assert.equal(stored.data.createAttempt, false);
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

test('an exact local window excludes the rounded Gmail edge and unreadable mail creates no ticket', async () => {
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
  assert.equal(f.issued.size, 0);
  assert.equal((await readMailProgress(f.store, '20', 'gen1')).outcomes.uncertain, 1);
  f.forward();
  await f.intake.poll(f.options);
  assert.equal(f.issued.size, 1);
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
