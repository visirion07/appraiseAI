import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

async function preview(t, seed = false) {
  const { server, url } = await startPreview(0, seed);
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const executablePath =
    process.env.CHROME_PATH ||
    [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const go = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    await page.locator('.content[aria-busy="false"]').waitFor();
  };
  return { page, url, go };
}

test(
  'an admin sets the shift and territory, the office accepts a suggestion and overrides it after a decline',
  { timeout: 90000 },
  async (t) => {
    const { page, url, go } = await preview(t);
    await page.goto(url);
    await page.getByRole('button', { name: /6.*Team permissions/i }).click();
    await go('Find users');
    await page.getByLabel('Person to add').selectOption('signer');
    await page
      .locator('.rolebox')
      .filter({ has: page.getByRole('heading', { name: 'Field executives' }) })
      .getByRole('button', { name: 'Add selected' })
      .click();
    await page.getByRole('button', { name: /Set coverage for Priya/ }).click();
    await page.getByLabel('Dispatch time zone').fill('Asia/Kolkata');
    await page.getByLabel('Territories', { exact: true }).fill('Jaipur West\nJaipur North');
    await page.getByLabel('Saturday', { exact: true }).check();
    await page.getByLabel('Sunday', { exact: true }).check();
    await page.getByLabel('All day', { exact: true }).check();
    await page.getByRole('button', { name: /7.*Test and activate/ }).click();
    await go('Test and activate');
    await page.goto(url + '/?workspace=1&as=office');
    await go('Create valuation');
    await go('Use fictional request');
    await page.getByLabel('Inspection territory').fill('Jaipur West');
    const enrollment = page.waitForRequest((r) => r.url().endsWith('/rpc/enroll'));
    await go('Create Jira work item');
    const { issueId } = (await enrollment).postDataJSON();
    await page.getByText(/lowest visible workload/).waitFor();
    assert.equal(await page.getByLabel('Assign field executive').inputValue(), 'field');
    await page.getByText(/0 visible assigned work items/).waitFor();
    await page.route(
      '**/rpc/dispatchRecommendation',
      async (route) => {
        const response = await route.fetch();
        const result = await response.json();
        result.data.configRevision++;
        await route.fulfill({ response, json: result });
      },
      { times: 1 },
    );
    await go('Refresh recommendation');
    await page.getByText(/field roster changed/i).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Assign inspection' }).isDisabled(), true);
    await go('Refresh recommendation');
    await page.getByText(/lowest visible workload/).waitFor();
    await go('Assign inspection');
    await go('Activity');
    await page.getByText(/Dispatch recommendation accepted/).waitFor();

    await page.goto(url + '/?issue=' + issueId + '&as=field');
    await go('Case document');
    await page.getByText('Return assignment to office', { exact: true }).click();
    await page.getByLabel('Decline reason').fill('Site is inaccessible during this shift');
    await go('Decline assignment');
    await page.goto(url + '/?issue=' + issueId + '&as=office');
    await page.getByText(/lowest visible workload/).waitFor();
    assert.equal(await page.getByLabel('Inspection territory').inputValue(), 'Jaipur West');
    await page.getByLabel('Assign field executive').selectOption('signer');
    await page.getByRole('button', { name: 'Use recommended executive' }).waitFor();
    await go('Assign inspection');
    await go('Activity');
    await page.getByText(/Manual office selection/).waitFor();
    const r = await page.request.post(url + '/rpc/detail', {
      headers: { 'X-Preview-Actor': 'office' },
      data: { issueId },
    });
    assert.equal((await r.json()).data.issue.assignee, 'signer');
  },
);

test(
  'an unclassified email shows its originals and waits for explicit office intake',
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await preview(t, true);
    const created = await page.request.post(url + '/rpc/nativeCreate', {
      headers: { 'X-Preview-Actor': 'office' },
      data: { summary: 'Valuation wanted' },
    });
    const { data: issueId } = await created.json();
    let state = 'importing';
    // The preview supplies this inbound provider record. The Jira issue and intake form are real preview components.
    await page.route('**/rpc/detail', async (route) => {
      const response = await route.fetch(),
        envelope = await response.json();
      if (envelope.data && !envelope.data.record) {
        envelope.data.mail = {
          state,
          subject: 'Valuation wanted',
          from: 'Intake Desk <desk@example.org>',
          receivedAt: '2026-12-14T08:30:00.000Z',
          intake: { source: 'Email', applicant: 'Example borrower' },
          reasons: ['Confirm the requested property.'],
          attachments: [
            {
              providerId: 'file-A',
              originalName: 'survey.pdf',
              status: state === 'importing' ? 'pending' : 'imported',
              ...(state === 'triage' ? { jiraAttachmentId: '52' } : {}),
            },
          ],
        };
      }
      await route.fulfill({ response, json: envelope });
    });
    await page.goto(url + '/?issue=' + issueId + '&as=office');
    await page.getByRole('heading', { name: 'Mailbox intake' }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Open valuation on this issue' }).isDisabled(),
      true,
    );
    assert.equal(await page.getByLabel('Property address').inputValue(), '');
    assert.equal(await page.getByLabel('Property type', { exact: false }).first().inputValue(), '');
    assert.equal(await page.getByLabel('Requester / bank').inputValue(), '');
    assert.equal(await page.getByLabel('Applicant').inputValue(), 'Example borrower');
    assert.equal(await page.getByRole('button', { name: 'Use fictional request' }).count(), 0);
    await page.getByText('Original attachments (1)').click();
    await page.getByText('survey.pdf · pending').waitFor();

    state = 'triage';
    await page.reload();
    await page.getByRole('heading', { name: 'Mailbox intake' }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Open valuation on this issue' }).isEnabled(),
      true,
    );
    await page.getByText('Confirm the requested property.').waitFor();
    await page.getByText('Original attachments (1)').click();
    await page.getByRole('button', { name: 'survey.pdf' }).waitFor();
  },
);
