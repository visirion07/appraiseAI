import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMailIntake, readMailProgress } from '../src/mail-intake.js';
import { makeRequestIdentity } from '../src/request-identity.js';
import { makeService } from '../src/service.js';
import { fixture } from '../scripts/fixture.js';
import { config, intake } from './fixtures.js';

const ctx = (accountId) => ({ projectId: '20', accountId });
const structured = [
  'Requester: Meridian',
  'Applicant: Example',
  'Property address: 42 Fictional Road',
  'Property ID: 42',
  'Property type: Independent house',
  'Purpose: Mortgage',
].join('\n');

async function setup(body = structured, overrides = {}, beforePoll) {
  const site = fixture();
  const configAtIntake = { ...config, offices: ['office', 'colleague'], ...overrides };
  await site.store.write('config:20', 0, configAtIntake);
  const service = (actor) => makeService(site.api(actor), site.store);
  if (beforePoll) await beforePoll(site, service);
  let row;
  let captured;
  const jira = {
    async createIssue({ marker, ownerId, intake }) {
      row = site.createIssue(intake.address || 'Incoming email');
      row.labels = ['appraise-ai', marker];
      row.assignee = ownerId;
      return { id: row.id, key: row.key };
    },
    async inspect() {},
    async inspectTarget(projectId, issueId, targetKey) {
      const target = site.issues.get(issueId);
      assert.equal(target.projectId, projectId);
      assert.equal(target.key, targetKey);
      assert.ok(target.labels.includes('appraise-ai'));
      return target;
    },
    async arrangeTriage() {},
  };
  const at = Date.parse('2026-12-16T05:00:00Z');
  const message = {
    id: 'm1',
    receivedAt: new Date(at - 5000).toISOString(),
    from: 'bank@example.invalid',
    subject: 'Fictional instruction',
    body,
  };
  const processed = new Set();
  const importer = makeMailIntake({
    store: site.store,
    jira,
    identity: makeRequestIdentity(site.store),
    now: () => new Date(at),
    async enroll(args) {
      captured = args;
      return service('app').enrollMail({ ...args, isActive: async () => true });
    },
  });
  await importer.poll({
    projectId: '20',
    provider: 'google',
    mailboxId: 'test@example.invalid',
    folder: 'ready-for-processing',
    connectionId: 'session-1',
    ownerId: configAtIntake.locations ? null : 'office',
    connectedAt: at - 60000,
    config: configAtIntake,
    isActive: async () => true,
    source: {
      async listReady() {
        return {
          ids: processed.has(message.id) ? [] : ['thread-1'],
          nextPageToken: '',
          checkpoint: 'watermark',
        };
      },
      async markProcessing({ messageIds }) {
        assert.deepEqual(messageIds, [message.id]);
        for (const id of messageIds) processed.add(id);
        return { marked: messageIds.length };
      },
      async getReadyAttachment() {
        throw Error('Unexpected attachment');
      },
      async getReadyThread() {
        return {
          ...message,
          id: 'thread-1',
          eligible: !processed.has(message.id),
          messageIds: [message.id],
          messages: [message],
          attachments: [],
          more: false,
        };
      },
    },
  });
  return { site, service, row, captured };
}

test('ready email immediately dispatches by its property PIN and keeps the same owner after the brief arrives', async () => {
  const locations = [
    {
      id: 'west',
      name: 'West',
      areas: ['030001'],
      coordinates: '',
      employees: [{ accountId: 'office', role: 'both', areas: ['030001'] }],
    },
    {
      id: 'east',
      name: 'East',
      areas: ['040002'],
      coordinates: '',
      employees: [
        { accountId: 'colleague', role: 'office', areas: [] },
        { accountId: 'field', role: 'field', areas: ['040002'] },
      ],
    },
  ];
  const { row, captured, service, site } = await setup(structured + '\nPIN code: 040002', {
    locations,
  });
  assert.equal(captured.ownerId, null);
  assert.equal(row.assignee, 'field');
  const scope = { issueId: row.id };
  const before = await service('office').detail(ctx('office'), scope);
  assert.equal(before.record.data.intake.postalCode, '040002');
  assert.equal(before.mail.officeOwner, null);
  assert.equal(before.record.data.casePreparation.state, 'waiting');
  await service('office').receiveAgentReport(ctx('office'), {
    ...scope,
    response:
      row.key + '/case-v1\n' + JSON.stringify({ instructions: 'Check the site.', questions: [] }),
  });
  assert.equal(row.assignee, 'field');
  const ready = await site.store.read('case:20:' + row.id);
  assert.equal(ready.data.routing.officeId, 'east');
  assert.equal(ready.data.officeOwner, 'colleague');
  assert.equal(ready.data.casePreparation.state, 'ready');
});

test('a new email with the manual valuation’s engagement reference links that original ticket without another case', async () => {
  let manual;
  const reference = 'DEMO-REF-15';
  const { site, row, captured } = await setup(
    structured + '\nRequest reference: ' + reference,
    {},
    async (site, service) => {
      manual = site.createIssue('Manual request');
      await service('office').enroll(ctx('office'), {
        issueId: manual.id,
        intake: { ...intake, applicant: 'Example', propertyId: '42', reference },
      });
    },
  );
  assert.equal(row, undefined);
  assert.equal(captured, undefined);
  const progress = await readMailProgress(site.store, '20', 'session-1');
  assert.equal(progress.outcomes.duplicate, 1);
  assert.equal(progress.lastDecision.issueKey, manual.key);
  assert.equal((await site.store.read('case:20:' + manual.id)).data.officeOwner, 'office');
});

test('complete mail is enrolled once under the configured office owner, audited as automatic, and starts Rovo', async () => {
  const { service, row, captured } = await setup();
  const detail = await service('office').detail(ctx('office'), { issueId: row.id });
  assert.equal(detail.record.data.officeOwner, 'office');
  assert.equal(detail.record.data.intake.source, 'Email');
  assert.equal(detail.record.data.audit[0].actor, 'Mailbox intake');
  assert.equal(detail.mail.messageId, 'm1');
  assert.equal(detail.mail.state, 'enrolled');
  assert.equal(detail.record.data.casePreparation.state, 'waiting');
  assert.ok(row.labels.includes('appraise-rovo-requested'));
  const replay = await service('app').enrollMail({ ...captured, isActive: async () => true });
  assert.equal(replay.existing, true);
  await assert.rejects(
    service('app').enrollMail({ ...captured, isActive: async () => false }),
    /changed|active/i,
  );
});

test('incomplete mail appears in the office queue and activity; another officer can complete it without changing the receiving owner', async () => {
  const { service, row } = await setup('Applicant: Example');
  const colleague = service('colleague');
  const { rows } = await colleague.list(ctx('colleague'), {});
  assert.equal(rows.find((r) => r.id === row.id).phase, 'Office triage');
  const detail = await colleague.detail(ctx('colleague'), { issueId: row.id });
  assert.equal(detail.record, null);
  assert.equal(detail.mail.intake.applicant, 'Example');
  assert.equal(detail.mail.intake.bank, undefined);
  assert.equal((await service('field').list(ctx('field'), {})).rows.length, 0);
  await assert.rejects(
    service('field').detail(ctx('field'), { issueId: row.id }),
    /no appraisal|office/i,
  );
  assert.ok(
    (await colleague.activity(ctx('colleague'), {})).rows.some((a) => a.event.includes(row.key)),
  );
  assert.ok(!row.labels.includes('appraise-rovo-requested'));
  await colleague.enroll(ctx('colleague'), {
    issueId: row.id,
    intake: { ...intake, source: 'Phone' },
  });
  const completed = await colleague.detail(ctx('colleague'), { issueId: row.id });
  assert.equal(completed.record.data.officeOwner, 'office');
  assert.equal(completed.record.data.audit[0].actor, 'colleague');
  assert.equal(completed.record.data.intake.source, 'Email');
  assert.equal(completed.mail.state, 'enrolled');
  assert.equal(row.assignee, completed.record.data.fieldOwner);
  assert.equal(completed.record.data.status, 'Assigned');
});

test('a new mail issue cannot be manually enrolled during the gap before its receipt is stored', async () => {
  const site = fixture();
  await site.store.write('config:20', 0, config);
  const row = site.createIssue('Received email');
  row.labels = ['appraise-ai', 'appraise-mail-' + 'a'.repeat(64)];
  const office = makeService(site.api('office'), site.store);
  assert.equal((await office.list(ctx('office'), {})).rows.length, 0);
  await assert.rejects(office.detail(ctx('office'), { issueId: row.id }), /No email receipt/);
  await assert.rejects(office.enroll(ctx('office'), { issueId: row.id, intake }), /import/i);
  await assert.rejects(
    office.enrollMail({
      projectId: '20',
      issueId: row.id,
      ownerId: 'office',
      intake,
      isActive: async () => true,
    }),
    /receipt/i,
  );
  assert.equal(await site.store.read('case:20:' + row.id), undefined);
});

test('a shared Jira issue only appears in the environment that owns its email receipt', async () => {
  const { site, row, service } = await setup('Applicant: Example');
  const actor = ctx('office');
  const own = service('office');
  const otherStore = fixture().store;
  await otherStore.write('config:20', 0, config);
  const other = makeService(site.api('office'), otherStore);
  assert.equal((await own.list(actor, {})).rows[0].phase, 'Office triage');
  assert.equal((await own.detail(actor, { issueId: row.id })).mail.state, 'triage');
  assert.deepEqual((await other.list(actor, {})).rows, []);
  assert.deepEqual((await other.activity(actor, {})).rows, []);
  await assert.rejects(other.detail(actor, { issueId: row.id }), /No email receipt/);
  await assert.rejects(other.enroll(actor, { issueId: row.id, intake }), /import/i);
  assert.equal(await otherStore.read('case:20:' + row.id), undefined);
});

test('an ambiguous firm format routes a complete email to office triage without starting Rovo', async () => {
  const formats = [
    { kind: 'case', pageId: '901', requester: 'Meridian' },
    { kind: 'case', pageId: '902', propertyType: 'Independent house' },
  ];
  const { service, row } = await setup(structured, { formats });
  const detail = await service('office').detail(ctx('office'), { issueId: row.id });
  assert.equal(detail.mail.state, 'triage');
  assert.match(detail.mail.reasons.join(' '), /Ambiguous/);
  assert.equal(detail.record, null);
  assert.equal(row.labels.includes('appraise-rovo-requested'), false);
});

test('an earlier mail ticket rejected on re-screening stays read-only even with complete office intake', async () => {
  for (const decision of ['duplicate', 'review', 'uncertain', 'irrelevant']) {
    const { site, service, row } = await setup('Applicant: Example');
    const { ref } = (await site.store.read('mail-issue:20:' + row.id)).data;
    const receipt = await site.store.read(ref);
    await site.store.write(ref, receipt.revision, {
      ...receipt.data,
      state: 'held',
      screeningDecision: decision,
    });
    const office = service('colleague');
    assert.equal((await office.detail(ctx('colleague'), { issueId: row.id })).mail.state, 'held');
    assert.equal(
      (await office.list(ctx('colleague'), {})).rows.find((r) => r.id === row.id).phase,
      'Held after mail screening',
    );
    await assert.rejects(
      office.enroll(ctx('colleague'), {
        issueId: row.id,
        intake: { ...intake, source: 'Phone' },
        screeningDecision: 'valuation',
      }),
      /held after mail screening/i,
    );
    await assert.rejects(
      service('app').enrollMail({
        projectId: '20',
        issueId: row.id,
        ownerId: 'office',
        isActive: async () => true,
      }),
      /held after mail screening/i,
    );
    assert.equal(await site.store.read('case:20:' + row.id), undefined);
    assert.ok(!row.labels.includes('appraise-rovo-requested'));
  }
});

test('an office save racing a newly held receipt cannot publish a case or its request claims', async () => {
  const { site, service, row } = await setup('Applicant: Example');
  const { ref } = (await site.store.read('mail-issue:20:' + row.id)).data;
  const commit = site.store.commitRequestClaims;
  let once = true;
  site.store.commitRequestClaims = async (writes, enrollment) => {
    if (enrollment && once) {
      once = false;
      const receipt = await site.store.read(ref);
      await site.store.write(ref, receipt.revision, {
        ...receipt.data,
        state: 'held',
        screeningDecision: 'irrelevant',
      });
    }
    return commit(writes, enrollment);
  };
  await assert.rejects(
    service('office').enroll(ctx('office'), { issueId: row.id, intake }),
    /screening decision changed/i,
  );
  assert.equal(await site.store.read('case:20:' + row.id), undefined);
  assert.equal((await site.store.read(ref)).data.state, 'held');
  assert.ok(!row.labels.includes('appraise-rovo-requested'));
});

test('an office tag withdrawn after ticket creation has its own status and blocks enrollment', async () => {
  const { site, service, row } = await setup('Applicant: Example');
  const { ref } = (await site.store.read('mail-issue:20:' + row.id)).data;
  const receipt = await site.store.read(ref);
  await site.store.write(ref, receipt.revision, {
    ...receipt.data,
    state: 'held',
    screeningDecision: 'withdrawn',
  });
  const officer = service('office');
  const { rows } = await officer.list(ctx('office'), {});
  assert.equal(rows.find((issue) => issue.id === row.id).phase, 'Office tag withdrawn');
  await assert.rejects(
    officer.enroll(ctx('office'), { issueId: row.id, intake }),
    /withdrew the ready-for-processing tag/,
  );
});
