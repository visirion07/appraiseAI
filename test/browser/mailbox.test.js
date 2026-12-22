import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

const executablePath =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(existsSync);

function stopAfterTest(t, server) {
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
}

test(
  'only a project admin can set up a mailbox and explicitly reconcile an uncertain Jira write',
  { timeout: 90000 },
  async (t) => {
    const { server, url } = await startPreview(0, true);
    stopAfterTest(t, server);
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    // Substitute only the mailbox service. No provider consent page or credential is used.
    await page.addInitScript(() => {
      window.open = (target) => {
        window.testConsent = target;
      };
    });
    const base = {
      connected: false,
      pending: false,
      needsReconnect: false,
      ownerId: '',
      provider: '',
      folder: '',
      ready: { google: false, microsoft: true },
      callbackUrl: 'https://fixture.example/mail-callback',
      progress: null,
      lastRun: null,
    };
    let state = structuredClone(base);
    const requests = [];
    const marker = 'appraise-mail-' + '1'.repeat(64);
    const waiting = {
      reason: 'Waiting for Jira to confirm the attachment upload.',
      marker,
      confirmationId: 'receipt-1',
      originalName: 'survey.pdf',
      jiraFilename: 'mail-tag-survey.pdf',
      issueId: '713',
    };
    const consent =
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=synthetic';
    await page.route('**/rpc/mailbox*', async (route) => {
      const method = new URL(route.request().url()).pathname.split('/').at(-1);
      const args = route.request().postDataJSON();
      requests.push({ method, args });
      let result;
      if (method === 'mailboxStatus') result = state;
      if (method === 'mailboxConnect') {
        Object.assign(state, { pending: true, ...args });
        result = {
          url:
            args.provider === 'microsoft'
              ? consent
              : 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic',
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          callbackUrl: state.callbackUrl,
        };
      }
      if (method === 'mailboxPoll') {
        state.progress = {
          cursor: '2026-12-15T08:00:00Z',
          processed: 2,
          windowEnd: '2026-12-15T09:00:00Z',
          waiting,
        };
        state.lastRun = {
          status: 'waiting',
          processed: 1,
          message: 'Waiting for Jira',
          at: '2026-12-15T09:00:00Z',
        };
        result = state;
      }
      if (method === 'mailboxConfirmAbsent') {
        state.progress.waiting = null;
        result = state;
      }
      if (method === 'mailboxDisconnect') {
        state = structuredClone(base);
        result = state;
      }
      assert.ok(result, method);
      await route.fulfill({ json: { ok: true, data: result } });
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const gmailAccess = page.getByText(
      /Google grants Gmail read and modify access across the selected mailbox/,
    );
    await page.goto(url + '/?workspace=1&as=office');
    await page.getByRole('heading', { name: 'Valuation workspace' }).waitFor();
    assert.equal(await button('Mailbox').count(), 0);
    await page.goto(url + '/?workspace=1&as=admin');
    await button('Mailbox').click();
    await page.getByText('Mailbox intake is off.', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Jira Automation webhook secret').count(), 0);
    assert.equal(await page.getByLabel('OAuth redirect URL').inputValue(), base.callbackUrl);
    await page.getByLabel('Mailbox provider').selectOption('google');
    await gmailAccess.waitFor();
    assert.equal(await button('Connect mailbox').isDisabled(), true);
    await page.getByLabel('Mailbox provider').selectOption('microsoft');
    assert.equal(await page.getByLabel('Office assignee').count(), 0);
    assert.ok(await page.getByText(/Every five minutes/).isVisible());
    await button('Connect mailbox').click();
    await page.getByText('Waiting for mailbox consent.', { exact: true }).waitFor();
    assert.deepEqual(requests.find((r) => r.method === 'mailboxConnect').args, {
      provider: 'microsoft',
      workflow: 'office-tagged-threads',
      ownerId: '',
    });
    assert.equal(await page.evaluate(() => window.testConsent), consent);

    Object.assign(state, {
      connected: true,
      pending: false,
      mailboxAddress: 'valuations@example.org',
      connectionId: 'generation-1',
      connectedAt: '2026-12-15T08:00:00Z',
    });
    await button('Refresh mailbox status').click();
    await page.getByText('valuations@example.org').waitFor();
    await button('Poll now').click();
    await page.getByText('mail-tag-survey.pdf', { exact: true }).waitFor();
    assert.equal(await button('Allow retry').isDisabled(), true);
    await page.getByRole('checkbox', { name: /checked Jira/ }).check();
    waiting.confirmationId = 'receipt-2';
    await button('Refresh mailbox status').click();
    await page.locator('.content[aria-busy="false"]').waitFor();
    assert.equal(await button('Allow retry').isDisabled(), true);
    await page.getByRole('checkbox', { name: /checked Jira/ }).check();
    await button('Allow retry').click();
    await page.getByText('mail-tag-survey.pdf', { exact: true }).waitFor({ state: 'detached' });
    assert.deepEqual(requests.find((r) => r.method === 'mailboxConfirmAbsent').args, {
      marker,
      confirmationId: 'receipt-2',
      confirmed: true,
    });
    await button('Disconnect mailbox').click();
    await page.getByText('Mailbox intake is off.', { exact: true }).waitFor();

    state.ready.google = true;
    await button('Refresh mailbox status').click();
    await page.getByLabel('Mailbox provider').selectOption('google');
    await gmailAccess.waitFor();
    assert.equal(await page.getByLabel('Recipient address').count(), 0);
    await button('Connect mailbox').click();
    await page.getByText('Waiting for mailbox consent.', { exact: true }).waitFor();
    assert.deepEqual(requests.filter((r) => r.method === 'mailboxConnect').at(-1).args, {
      provider: 'google',
      workflow: 'office-tagged-threads',
      ownerId: '',
    });
    Object.assign(state, { pending: false, connected: true });
    await button('Refresh mailbox status').click();
    await page.getByText('Mailbox intake is connected.', { exact: true }).waitFor();
    await gmailAccess.waitFor();

    let mail = {
      provider: 'google',
      folder: 'to:team+valuations@example.org',
      messageId: 'source-message-7',
      subject: 'Mortgage valuation request',
      from: 'desk@example.org',
      receivedAt: '2026-12-15T08:00:00Z',
      attachments: [
        {
          providerId: 'original-3',
          originalName: 'loan-instruction.pdf',
          jiraAttachmentId: '73',
          status: 'imported',
        },
      ],
    };
    await page.route('**/rpc/detail', async (route) => {
      const response = await route.fetch();
      const envelope = await response.json();
      envelope.data.mail = mail;
      await route.fulfill({ response, json: envelope });
    });
    await page.goto(url + '/?issue=24&as=office');
    await page.getByText('Original intake email', { exact: true }).click();
    await page.getByText('source-message-7').waitFor();
    await button('loan-instruction.pdf').waitFor();

    mail = {
      state: 'followup',
      threadId: 'thread-6',
      followupCount: 1,
      followups: [
        {
          noteId: '900',
          messageIds: ['reply-7'],
          from: 'desk@example.org',
          receivedAt: '2026-12-16T10:00:00Z',
          subject: 'Revised site plan',
          attachments: [
            {
              providerId: 'source-4',
              originalName: 'updated-plan.pdf',
              jiraAttachmentId: '74',
              status: 'imported',
            },
          ],
        },
      ],
    };
    await page.reload();
    await page.getByText('Email follow-ups', { exact: true }).click();
    await page.getByText('Revised site plan', { exact: true }).waitFor();
    await button('updated-plan.pdf').waitFor();
  },
);

test(
  'one poll processes multiple tagged conversations, combines an older thread and skips an untagged reply',
  { timeout: 90000 },
  async (t) => {
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = async (name) => {
      await button(name).click();
      await page.locator('.content[aria-busy="false"]').waitFor();
    };
    const standard = await startPreview(0);
    stopAfterTest(t, standard.server);
    await page.goto(standard.caseUrl);
    await page.getByRole('button', { name: /7.*Test and activate/ }).click();
    await click('Test and activate');
    await click('Mailbox');
    await page.getByText('Mailbox intake is off.', { exact: true }).waitFor();
    assert.equal(await button('Connect mailbox').count(), 0);
    await page.getByText(/npm run dev -- --mail-demo/).waitFor();

    const { server, url, caseUrl } = await startPreview(0, 'mail');
    stopAfterTest(t, server);
    const rpc = async (action, args = {}, actor = 'office') => {
      const response = await page.request.post(url + '/rpc/' + action, {
        headers: { 'X-Preview-Actor': actor },
        data: args,
      });
      const result = await response.json();
      assert.equal(result.ok, true, result.message);
      return result.data;
    };
    await page.goto(caseUrl);
    await click('Mailbox');
    await page.getByText(/Fictional mailbox\. Select Poll now/).waitFor();
    await page.getByText('demo@example.org', { exact: true }).waitFor();
    const before = (await rpc('list')).rows;
    await click('Poll now');
    const status = await rpc('mailboxStatus', {}, 'admin');
    assert.equal(status.lastRun.status, 'complete', JSON.stringify(status.lastRun));
    assert.equal(status.progress.processed, 3);
    assert.match(status.previewMessage, /Messages carrying processing: 4/);
    assert.deepEqual(status.progress.outcomes, {
      enrolled: 1,
      triage: 1,
      duplicate: 1,
    });
    const rows = (await rpc('list')).rows;
    const fresh = rows.filter((r) => !before.some((existing) => existing.id === r.id));
    assert.equal(fresh.length, 2);
    const enrolled = fresh.find((r) => r.address === '18 Fictional Park Road, Jaipur');
    const triage = fresh.find((r) => r.phase === 'Office triage');
    assert.ok(enrolled && triage && enrolled.id !== triage.id, JSON.stringify(fresh));
    assert.equal(status.progress.lastDecision.issueKey, enrolled.key);
    assert.equal(triage.assignee, null);
    const received = await rpc('detail', { issueId: enrolled.id });
    assert.equal(received.mail.state, 'enrolled');
    assert.deepEqual(received.mail.messageIds, ['fictional-mail-1', 'fictional-mail-1-reply']);
    assert.ok(!JSON.stringify(received).includes('Untagged private reply'));
    assert.equal(received.record.data.intake.source, 'Email');
    assert.equal(received.record.data.casePreparation.state, 'ready');
    assert.equal(received.record.data.officeOwner, 'office');
    assert.equal(received.record.data.routing.officeId, 'jaipur');
    assert.equal(received.issue.assignee, 'field');
    assert.equal(received.mail.attachments.length, 1);
    const original = received.mail.attachments[0];
    assert.equal(original.originalName, 'sample-instruction.txt');
    assert.equal(original.status, 'imported');
    const file = await page.request.get(
      url + '/rest/api/3/attachment/content/' + original.jiraAttachmentId,
    );
    assert.equal(file.ok(), true);
    assert.match(await file.text(), /^Fictional bank instruction\./);
    await click('Poll now');
    assert.deepEqual(
      (await rpc('list')).rows.map((r) => r.id).sort(),
      rows.map((r) => r.id).sort(),
    );
    const repeated = await rpc('detail', { issueId: enrolled.id });
    assert.deepEqual(repeated.mail.attachments, received.mail.attachments);
    assert.equal(repeated.issue.attachments.length, 1);

    await click('Summary');
    await click(enrolled.key);
    await page.getByText('Intake conversation', { exact: true }).click();
    await page.getByText('fictional-thread-1', { exact: true }).waitFor();
    await button('sample-instruction.txt').waitFor();
    await page.goto(url + '/?issue=' + triage.id + '&as=office');
    await page.getByRole('heading', { name: 'Mailbox intake' }).waitFor();
    await page.getByText('Fictional request awaiting property details', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Property address').inputValue(), '');
    assert.equal(
      await page.getByRole('combobox', { name: 'Property type *', exact: true }).inputValue(),
      '',
    );
    assert.ok(await button('Mark ready for processing').isEnabled());
  },
);
