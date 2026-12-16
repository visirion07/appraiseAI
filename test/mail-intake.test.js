import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from '../scripts/fixture.js';
import { config } from './fixtures.js';
import { parseMailIntake, readMailSummary, readMailProvenance } from '../src/mail-intake.js';

const formed = [
  'Requester: Meridian',
  'Applicant: Demo owner',
  'Property address: 42 Fictional Road',
  'Property ID: Jaipur / 42',
  'Property type: independent house',
  'Purpose: Mortgage',
].join('\n');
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

test('only an explicitly designated date of valuation is taken from current instructions', () => {
  const message = { receivedAt: '2026-12-01', body: formed };
  const extract = (text) =>
    parseMailIntake({ ...message, body: message.body + '\n' + text }, config).intake.effectiveDate;
  assert.equal(extract('Please value the property as of 2026-12-07.'), '2026-12-07');
  assert.equal(extract('Deliver the report by 2026-12-07.'), '');
  assert.equal(extract('> Valuation date: 2026-12-07'), '');
  assert.equal(extract('Value the property as of 2026-02-30.'), '');
  assert.equal(
    parseMailIntake({ receivedAt: '2026-12-01', body: 'Meridian is assessing a house' }, config)
      .intake.bank,
    undefined,
  );
});

test('a legacy mail receipt and originals still open through the original case issue pointer', async () => {
  const { store } = fixture();
  const key = 'mail-receipt:20:' + 'e'.repeat(64);
  const receipt = {
    projectId: '20',
    issueId: '10',
    issueKey: 'VAL-10',
    provider: 'google',
    mailboxId: 'example',
    folder: 'INBOX',
    marker: 'appraise-mail-' + 'e'.repeat(64),
    messageId: 'old-message',
    state: 'held',
    screeningDecision: 'uncertain',
    subject: 'Legacy valuation',
    from: 'Example firm',
    receivedAt: '2026-12-01T00:00:00Z',
    filePages: [key + ':files'],
  };
  await store.write(key, 0, receipt);
  await store.write('mail-issue:20:10', 0, { ref: key });
  await store.write(key + ':files', 0, {
    rows: [
      {
        providerId: 'old-file',
        originalName: 'survey.pdf',
        status: 'imported',
        jiraAttachmentId: '15',
      },
    ],
  });
  assert.deepEqual((await readMailSummary(store, '20', '10')).guard, { key, expected: 1 });
  const data = await readMailProvenance(store, '20', '10');
  assert.deepEqual(data.messageIds, ['old-message']);
  assert.equal(data.state, 'held');
  assert.equal(data.screeningDecision, 'uncertain');
  assert.equal(data.attachments[0].jiraAttachmentId, '15');
  assert.deepEqual(data.followups, []);
  assert.equal(await readMailProvenance(store, '21', '10'), null);
  await store.write('case:20:10', 0, { phase: 'Closed' });
  assert.equal((await readMailProvenance(store, '20', '10')).state, 'enrolled');
});
