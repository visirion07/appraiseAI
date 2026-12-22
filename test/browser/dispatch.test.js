import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

async function preview(t, seed = false, options) {
  const { server, url } = await startPreview(0, seed, options);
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

async function returnNewAssignment(page, url, go, issueId) {
  const response = await page.request.post(url + '/rpc/detail', {
    headers: { 'X-Preview-Actor': 'office' }, data: { issueId },
  });
  const { issue, record } = (await response.json()).data;
  assert.equal(record.data.status, 'Assigned');
  await page.goto(url + '/?issue=' + issueId + '&as=' + issue.assignee);
  await go('Case document');
  await page.getByText('Reject assignment', { exact: true }).click();
  await page.getByLabel('Reason for rejection').fill('Outside my availability');
  await go('Return to office');
  await page.goto(url + '/?issue=' + issueId + '&as=office');
}

async function checkPrimaryButton(page, name) {
  const button = page.getByRole('button', { name, exact: true });
  const colors = (el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor];
  const white = 'rgb(255, 255, 255)';
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.mouse.move(0, 0);
    assert.deepEqual(
      await button.evaluate(colors),
      [white, 'rgb(14, 131, 121)'],
      name + ' at rest in ' + colorScheme,
    );
    if (process.env.APPRAISE_QA_DIR) {
      const filename = name.toLowerCase().replaceAll(' ', '-') + '-' + colorScheme + '.png';
      await button.screenshot({ path: path.join(process.env.APPRAISE_QA_DIR, filename) });
    }
    await button.hover();
    assert.deepEqual(
      await button.evaluate(colors),
      [white, 'rgb(15, 118, 110)'],
      name + ' on hover in ' + colorScheme,
    );
  }
  await page.mouse.move(0, 0);
  await page.emulateMedia({ colorScheme: null });
}

test('an unmapped Jira status shows a prompt and a missing saved status stays identifiable', async (t) => {
  const { page, url, go } = await preview(t, true);
  await page.route('**/rpc/workspace', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.config.mapping['New request'] = '';
    body.data.config.mapping.Assigned = 'retired-id';
    await route.fulfill({ response, json: body });
  });
  await page.goto(url + '/?workspace=1&as=admin');
  await go('Configuration');
  await page.getByRole('button', { name: /3.*Workflow/ }).click();
  const unmapped = page.getByLabel('New request', { exact: true });
  const retired = page.getByLabel('Assigned', { exact: true });
  assert.equal(await unmapped.inputValue(), '');
  assert.equal(await unmapped.locator('option:checked').innerText(), 'Choose a Jira status');
  assert.equal(await retired.inputValue(), 'retired-id');
  assert.equal(await retired.locator('option:checked').innerText(), 'Current selection unavailable');
  const available = await unmapped.locator('option:enabled').first().getAttribute('value');
  await unmapped.selectOption(available);
  assert.equal(await unmapped.inputValue(), available);
  assert.equal(await unmapped.getAttribute('data-show-hint'), null);
});

test(
  'team setup, field assignment and the mailbox use saved Jira names beyond the first 50 search results',
  { timeout: 90000 },
  async (t) => {
    const { page, url, go } = await preview(t, 'mail', { legacyRoster: true });
    const params = new Set();
    const admin = { headers: { 'X-Preview-Actor': 'admin' } };
    const ws = (await (await page.request.post(url + '/rpc/workspace', admin)).json()).data;
    const saved = await page.request.post(url + '/rpc/configure', {
      ...admin,
      data: {
        revision: ws.configRevision,
        config: { ...ws.config, reviewers: [...ws.config.reviewers, 'signer', 'missing-reviewer'] },
      },
    });
    assert.equal(saved.ok(), true);
    // A populated Jira site's first search page need not include anyone on this firm's saved roster.
    await page.route('**/rpc/people', async (route) => {
      const args = route.request().postDataJSON();
      if (!args.roster && !args.query) {
        return route.fulfill({
          json: {
            ok: true,
            data: Array.from({ length: 50 }, (_, i) => ({
              id: 'other-' + i,
              name: 'Unrelated person ' + i,
            })),
          },
        });
      }
      if (args.roster) params.add(args.roster);
      if (args.roster === 'team') {
        const response = await route.fetch();
        const result = await response.json();
        result.data.find((u) => u.id === 'signer').active = false;
        return route.fulfill({ response, json: result });
      }
      return route.continue();
    });
    await page.goto(url + '/?workspace=1&as=admin');
    await go('Configuration');
    await page.getByRole('button', { name: /6.*Team permissions/i }).click();
    await page
      .getByRole('button', {
        name: 'Remove Riya · Office reviewer from Office intake',
        exact: true,
      })
      .waitFor();
    await page
      .getByRole('button', { name: 'Set coverage for Priya · Field executive', exact: true })
      .waitFor();
    await page
      .getByRole('button', { name: 'Remove Arun · Approver (inactive) from Reviewing officers' })
      .waitFor();
    await page
      .getByRole('button', {
        name: 'Remove Name unavailable (missing-reviewer) from Reviewing officers',
      })
      .waitFor();
    await page.getByText(/These people can receive new valuations/).waitFor();
    await page.getByLabel('Find a Jira user').fill('Vikram');
    await go('Find users');
    assert.equal(
      await page.getByLabel('Person to add').locator('option:checked').innerText(),
      'Vikram · Firm admin',
    );
    await go('Mailbox');
    await page.locator('dd').filter({ hasText: 'Riya · Office reviewer' }).waitFor();
    await page.goto(url + '/?workspace=1&as=office');
    await go('Create valuation');
    await go('Use fictional request');
    await page.getByLabel('Request reference').fill('ROSTER-TEST-25');
    const enrollment = page.waitForRequest((r) => r.url().endsWith('/rpc/enroll'));
    await go('Mark ready for processing');
    await returnNewAssignment(page, url, go, (await enrollment).postDataJSON().issueId);
    const selector = page.getByLabel('Assign field executive');
    await selector
      .getByRole('option', { name: 'Priya · Field executive', exact: true })
      .waitFor({ state: 'attached' });
    assert.deepEqual(await selector.locator('option').allTextContents(), [
      'Priya · Field executive',
    ]);
    assert.deepEqual(params, new Set(['team', 'offices', 'fieldTeam']));
    await page.goto(url + '/?workspace=1&as=admin');
    await go('Configuration');
    await page.getByRole('button', { name: /6.*Team permissions/i }).click();
    await go('Remove Riya · Office reviewer from Office intake');
    await page.getByRole('button', { name: /7.*Test and activate/i }).click();
    await go('Test and activate');
    await go('Mailbox');
    await page.getByText(/Choose who will receive new email tickets.*Test and activate/).waitFor();
    await go('Open configuration');
    await page.getByRole('heading', { name: 'Set up appraise.ai' }).waitFor();
  },
);

test(
  'an admin sets the shift and territory, the office accepts a suggestion and overrides it after a decline',
  { timeout: 90000 },
  async (t) => {
    const { page, url, go } = await preview(t, true, { legacyRoster: true });
    await page.goto(url + '/?workspace=1&as=admin');
    await go('Configuration');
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
    await page.getByLabel('Request reference').fill('LEGACY-SHIFT-TEST');
    await page.getByLabel('Inspection territory').fill('Jaipur West');
    const enrollment = page.waitForRequest((r) => r.url().endsWith('/rpc/enroll'));
    await go('Mark ready for processing');
    const { issueId } = (await enrollment).postDataJSON();
    await returnNewAssignment(page, url, go, issueId);
    await page.getByText(/lowest visible workload/).waitFor();
    assert.equal(await page.getByLabel('Assign field executive').inputValue(), 'field');
    await page.getByText(/1 visible assigned work items/).waitFor();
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
    await checkPrimaryButton(page, 'Assign inspection');
    await go('Assign inspection');
    await go('Activity');
    await page.getByText(/Dispatch recommendation accepted/).waitFor();

    await page.goto(url + '/?issue=' + issueId + '&as=field');
    await go('Case document');
    await page.getByText('Reject assignment', { exact: true }).click();
    await page.getByLabel('Reason for rejection').fill('Site is inaccessible during this shift');
    await go('Return to office');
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
  'a firm onboards two offices, dispatches directly from the matching office and overrides the field assignment until acceptance',
  { timeout: 90000 },
  async (t) => {
    const { page, url, go } = await preview(t);
    await page.goto(url);
    await page.getByRole('button', { name: /6.*Team permissions/i }).click();
    await go('Remove office');
    await go('Find users');
    const person = page.getByLabel('Person to add');
    async function addOffice(name, areas) {
      await go('Add office');
      await page
        .getByRole('group', { name: 'New office', exact: true })
        .getByLabel('Office location')
        .fill(name);
      const office = page.getByRole('group', { name, exact: true });
      await office.getByLabel('Office PINs or areas').fill(areas);
      return office;
    }
    async function addPerson(office, id, name, role, coverage) {
      await person.selectOption(id);
      await office.getByRole('button', { name: 'Add selected employee' }).click();
      const row = office
        .locator('.rolebox')
        .filter({ has: page.getByRole('heading', { name, exact: true }) });
      await row.getByLabel('Employee role').selectOption(role);
      if (coverage) await row.getByLabel('Field coverage').fill(coverage);
    }
    const jaipur = await addOffice('Jaipur', '302021');
    await addPerson(jaipur, 'office', 'Riya · Office reviewer', 'office');
    await addPerson(jaipur, 'field', 'Priya · Field executive', 'field', '302021, Jaipur West');
    const ajmer = await addOffice('Ajmer', '305001');
    await addPerson(ajmer, 'signer', 'Arun · Approver', 'both', '305001, Civil Lines');
    assert.equal(
      await jaipur.getByRole('button', { name: 'Add selected employee' }).isDisabled(),
      true,
    );
    await page.getByRole('button', { name: /7.*Test and activate/i }).click();
    await go('Test and activate');
    await go('Mailbox');
    await page.getByText(/One firm mailbox serves all office locations/).waitFor();
    assert.equal(await page.getByLabel('Office assignee').count(), 0);
    await page.goto(url + '/?workspace=1&as=office');
    await go('Create valuation');
    await go('Use fictional request');
    await page.getByLabel('Property address').fill('24 Station Road, Ajmer');
    await page.getByLabel('Property PIN / ZIP code').fill('305001');
    const enrollment = page.waitForRequest((r) => r.url().endsWith('/rpc/enroll'));
    await go('Mark ready for processing');
    const { issueId } = (await enrollment).postDataJSON();
    await page.getByText(/Responsible office employee: Arun/).waitFor();
    const openAs = (who) => page.goto(url + '/?issue=' + issueId + '&as=' + who);
    await page.getByText(/Assigned field executive: Arun/).waitFor();
    // A different field-only member uses the override through the actual issue panel.
    await openAs('field');
    await page.getByLabel('Override field executive').selectOption('field');
    await go('Override field assignment');
    await page.getByText(/Assigned field executive: Priya/).waitFor();
    await checkPrimaryButton(page, 'Open field assignment');
    await go('Open field assignment');
    await go('Accept and start inspection');
    await openAs('office');
    await page.getByText('Inspection in progress', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Override field assignment' }).count(), 0);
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
      await page.getByRole('button', { name: 'Mark ready for processing' }).isDisabled(),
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
      await page.getByRole('button', { name: 'Mark ready for processing' }).isEnabled(),
      true,
    );
    await page.getByText('Confirm the requested property.').waitFor();
    await page.getByText('Original attachments (1)').click();
    await page.getByRole('button', { name: 'survey.pdf' }).waitFor();
    state = 'held';
    await page.reload();
    await page.getByRole('heading', { name: 'Email intake held' }).waitFor();
    await page.getByText('Confirm the requested property.').waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Mark ready for processing' }).count(),
      0,
    );
    assert.equal(await page.getByLabel('Property address').count(), 0);
  },
);
