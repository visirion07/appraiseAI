import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

async function isolatedPreview(t, mode, viewport) {
  const { server, url, site } = await startPreview(0, mode);
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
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
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(7000);
  return { page, url, site };
}

test('onboarding explains the Jira-only path and verifies optional Confluence pages in place', async (t) => {
  const { page, url, site } = await isolatedPreview(t, false, { width: 390, height: 844 });
  const originalApi = site.api;
  let connected = false;
  site.api = (actor) => ({ ...originalApi(actor), confluenceConnected: connected });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const go = async (name) => {
    await button(name).click();
    await page.locator('.content[aria-busy="false"]').waitFor();
  };
  await page.goto(url);
  await page.getByText(/Confluence is optional/).waitFor();
  await button('Jira Automation rule for Rovo').waitFor();
  await go('4 Knowledge sources');
  const sop = page.getByLabel('Firm SOP page ID');
  const bank = page.getByLabel('Requester guideline page ID');
  await sop.fill('');
  await bank.fill('');
  await button('Atlassian Administration').waitFor();
  await go('Check connection');
  await page.getByText(/Confluence is not connected/).waitFor();
  await go('7 Test and activate');
  await page.getByText(/Built-in library only/).waitFor();
  await go('Test and activate');
  await go('Knowledge Brain');
  await page.getByText('Using the built-in library').waitFor();
  await page.getByText('Read the field and valuation knowledge sources').click();
  await page.getByLabel('Knowledge source').selectOption('case-template');
  assert.match(await page.locator('.skill-text').innerText(), /Evidence register/);
  await go('Set up Confluence');
  assert.equal(await sop.inputValue(), '');
  connected = true;
  await go('Check connection');
  await page.getByText('Connected to this site', { exact: true }).waitFor();
  await sop.fill('901');
  await bank.fill('999');
  await go('Check pages');
  await page.getByText(/Northstar inspection SOP · v1/).waitFor();
  await page.getByText(/Unavailable. Check the site connection/).waitFor();
  await bank.fill('902');
  assert.equal(await page.getByText(/Northstar inspection SOP · v1/).count(), 0);
  await go('Check pages');
  await page.getByText(/Meridian evidence guidelines · v1/).waitFor();
  assert.equal((await site.store.read('config:20')).data.sopPage, '');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await go('7 Test and activate');
  await page.getByText(/Built-in library and 2 Confluence pages/).waitFor();
  await go('Test and activate');
  await go('Knowledge Brain');
  await button('Northstar inspection SOP · v1').waitFor();
  await button('Meridian evidence guidelines · v1').waitFor();
  assert.equal(await button('Set up Confluence').count(), 0);
});

test('a Jira reassignment can be confirmed and the inspection started directly from visit verification', async (t) => {
  const { page, url, site } = await isolatedPreview(t, 'firm', {
    width: 390,
    height: 844,
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function go(name) {
    await button(name).click();
    await page.locator('.content[aria-busy="false"]').waitFor();
  }
  const admin = { 'X-Preview-Actor': 'admin' };
  const ws = (
    await (
      await page.request.post(url + '/rpc/workspace', {
        headers: admin,
        data: {},
      })
    ).json()
  ).data;
  const configured = await page.request.post(url + '/rpc/configure', {
    headers: admin,
    data: {
      revision: ws.configRevision,
      config: { ...ws.config, locations: ws.config.locations.map((o) => ({
        ...o, employees: o.employees.map((p) => p.accountId === 'office' ? { ...p, role: 'both', areas: ['302099'] } : p),
      })) },
    },
  });
  assert.equal(configured.status(), 200);
  await page.goto(url + '/?workspace=1&as=office');
  await go('Create valuation');
  await go('Use fictional request');
  await page.getByLabel('Request reference').fill('VISIT-CONTROLS');
  const enrolling = page.waitForRequest((r) => r.url().endsWith('/rpc/enroll'));
  await go('Mark ready for processing');
  const { issueId } = (await enrolling).postDataJSON();
  await page.getByText(/Assigned field executive: Priya/).waitFor();
  await go('Case document');
  await go('2 Visit verification');
  const present = page.getByLabel('Person present / relationship');
  const access = page.getByLabel('Site access');
  assert.equal(await present.isDisabled(), true);
  await page.getByText(/Priya.*can accept/i).waitFor();
  assert.equal(await button('Accept and start inspection').count(), 0);

  // Reproduce a change made in Jira's own assignee picker.
  Object.assign(site.issues.get(issueId), {
    assignee: 'office',
    assigneeName: 'Riya',
  });
  await go('Refresh');
  await go('Use Jira assignee');
  await page.getByRole('heading', { name: 'Visit verification' }).waitFor();
  assert.equal(await access.isDisabled(), true);
  await go('Accept and start inspection');
  assert.equal(await access.inputValue(), '');
  assert.equal(await access.locator('option:checked').innerText(), 'Choose site access');
  assert.equal(await access.locator('option[value=""]').count(), 1);
  await present.fill('Owner at the inspection');
  await access.focus();
  await access.press('f');
  await access.press('Tab');
  assert.equal(await access.inputValue(), 'Full access');
  await page.getByLabel('Occupancy').selectOption('Owner occupied');
  const appearance = await access.evaluate((el) => getComputedStyle(el).appearance);
  const padding = await access.evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineEnd));
  assert.equal(appearance, 'none');
  assert.ok(padding >= 30, 'The selected text has room for the inset dropdown arrow');
  await go('Save draft');
  // Jira remounts its issue panel after the native status changes.
  await page.goto(url + '/?issue=' + issueId + '&as=office');
  await page.getByRole('heading', { name: 'Visit verification' }).waitFor();
  assert.equal(await present.inputValue(), 'Owner at the inspection');
  assert.equal(await access.inputValue(), 'Full access');
  assert.equal(await page.getByLabel('Occupancy').inputValue(), 'Owner occupied');
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
  );
});

test(
  'the field case retains its source register and the same skill is readable from Knowledge Brain',
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await isolatedPreview(t, true, { width: 390, height: 844 });
    await page.goto(url);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Knowledge Brain').click();
    await page.getByText('Read the field and valuation knowledge sources', { exact: true }).click();
    assert.equal(await page.getByText('Historical valuation', { exact: true }).count(), 0);
    assert.equal(await button('VAL-19').count(), 0);
    await page.getByLabel('Knowledge source').selectOption('case-template');
    assert.match(await page.locator('.skill-text').innerText(), /Evidence register/);
    await page.goto(url + '/?issue=24');
    await page.getByLabel('Preview identity').selectOption('field');
    await button('Sources').click();
    await button('VAL-19').waitFor();
    await button('Case document').click();
    await button('6 Documents and observations').click();
    const register = page
      .locator('details.handoff-table')
      .filter({ has: page.locator('summary').filter({ hasText: 'Evidence register' }) });
    await register.locator('summary').click();
    await button('Add source').click();
    assert.equal(await register.getByLabel('Source ID', { exact: true }).inputValue(), 'E1');
    await register.getByLabel('File or document title').fill('Fictional deed copy');
    await register.getByLabel('Evidence available').selectOption('copy');
    await register.getByLabel('Page, section or exhibit locator').fill('Survey plan, page 2');
    await button('Save draft').click();
    await page.locator('.content[aria-busy="false"]').waitFor();
    await page.reload();
    await button('Case document').click();
    await button('6 Documents and observations').click();
    await register.locator('summary').click();
    assert.equal(
      await register.getByLabel('Page, section or exhibit locator').inputValue(),
      'Survey plan, page 2',
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
  },
);

test(
  'the Juniper demo opens directly in the officer editor and saves a real edit to the populated firm table',
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await isolatedPreview(t, 'firm', { width: 1350, height: 900 });
    await page.goto(url);
    const doc = page.getByRole('textbox', { name: 'Report working document' });
    await doc.getByRole('heading', { name: 'Juniper engagement particulars' }).waitFor();
    assert.equal(await page.getByLabel('Preview identity').inputValue(), 'office');
    assert.match(await doc.innerText(), /Reached via the internal stair/);
    const applicant = doc.getByRole('cell', { name: 'Ananya Example', exact: true }).first();
    await applicant.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' (verified)');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await page.getByText(/Edits saved/).waitFor();
    await page.reload();
    await doc
      .getByRole('cell', { name: 'Ananya Example (verified)', exact: true })
      .first()
      .waitFor();
    const template = await page.request.get(url + '/wiki/pages/viewpage.action?pageId=4194305');
    assert.match(await template.text(), /<h2>Juniper engagement particulars<\/h2>/);
    assert.doesNotMatch(await template.text(), /Ananya Example \(verified\)/);
  },
);

test(
  'native date inputs survive intake, the checked inspection, and the officer report',
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await isolatedPreview(t, 'firm', { width: 1200, height: 900 });
    const button = (name) => page.getByRole('button', { name, exact: true });
    async function go(name) {
      await button(name).click();
      await page.locator('.content[aria-busy="false"]').waitFor();
    }
    await page.goto(url + '/?workspace=1&as=office');
    await go('Create valuation');
    await go('Use fictional request');
    await page.getByLabel('Request reference').fill('DATE-TEST-25');
    await page.getByLabel('Branch / area office').fill('Format pipeline demo');
    await page.getByLabel('Effective valuation date').fill('2026-12-11');
    const enrolled = page.waitForRequest((req) => req.url().endsWith('/rpc/enroll'));
    await go('Mark ready for processing');
    const payload = (await enrolled).postDataJSON();
    assert.equal(
      payload.intake.effectiveDate,
      '2026-12-11',
      'Intake sends the selected effective date',
    );
    const scope = '/?issue=' + payload.issueId;
    await page.goto(url + scope + '&as=field');
    await go('Case document');
    await go('Accept and start inspection');
    await go('Load fictional inspection');
    await go('Check data');
    await go('Complete fictional inspection');
    await go('2 Visit verification');
    await page.getByLabel('Field visit date').fill('2026-12-09');
    await go('6 Documents and observations');
    await page.getByLabel('Roof access', { exact: false }).fill('The internal stair was open.');
    const saved = page.waitForRequest(
      (req) => req.url().endsWith('/rpc/change') && req.postDataJSON().command === 'saveField',
    );
    await go('Save draft');
    assert.equal(
      (await saved).postDataJSON().args.form.visitDate,
      '2026-12-09',
      'The saved field form sends its recorded visit date',
    );
    await page.reload();
    await go('Case document');
    await go('2 Visit verification');
    assert.equal(await page.getByLabel('Field visit date').inputValue(), '2026-12-09');
    await go('Check data');
    await go('Submit');
    for (const box of await page.locator('fieldset input[type=checkbox]').all()) await box.check();
    await go('Send to office for review');
    await page.goto(url + scope + '&as=office');
    const doc = page.getByRole('textbox', { name: 'Report working document' });
    await doc.getByRole('heading', { name: 'Juniper engagement particulars' }).waitFor();
    assert.match(
      await doc.getByRole('row').filter({ hasText: 'Inspection date' }).first().innerText(),
      /2026-12-09/,
    );
    const response = await page.request.post(url + '/rpc/detail', {
      headers: { 'X-Preview-Actor': 'office' },
      data: { issueId: payload.issueId },
    });
    const { data } = await response.json();
    assert.equal(data.sources.history, null);
    assert.equal(data.record.data.intake.effectiveDate, '2026-12-11');
    assert.equal(data.record.data.submissions[0].form.visitDate, '2026-12-09');
  },
);

for (const pickerEvent of ['input', 'change'])
  test(
    'native date entry survives focus loss and save with a single ' + pickerEvent + ' event',
    { timeout: 90000 },
    async (t) => {
      const { page, url } = await isolatedPreview(t, true, { width: 1200, height: 900 });
      await page.goto(url + '/?workspace=1&as=office');
      await page.getByRole('button', { name: 'Create valuation', exact: true }).click();
      await page.getByRole('button', { name: 'Use fictional request', exact: true }).click();
      const date = page.getByLabel('Effective valuation date');
      // A host date picker can update the control directly and notify listeners with a single native event.
      async function enterFromPicker(control, value) {
        await control.focus();
        await control.evaluate(
          (node, { date, event }) => {
            node.value = date;
            node.dispatchEvent(new Event(event, { bubbles: true }));
          },
          { date: value, event: pickerEvent },
        );
      }
      await enterFromPicker(date, '2026-12-11');
      await page.getByLabel('Branch / area office').fill('Format pipeline demo');
      assert.equal(await date.inputValue(), '2026-12-11');
      await page.goto(url + '/?issue=24&as=field');
      await page.getByRole('button', { name: 'Case document', exact: true }).click();
      await page.getByRole('button', { name: '2 Visit verification', exact: true }).click();
      const visit = page.getByLabel('Field visit date');
      await enterFromPicker(visit, '2026-12-09');
      await page.getByLabel('Person present / relationship').fill('On-site caretaker');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await page.locator('.content[aria-busy="false"]').waitFor();
      await page.reload();
      await page.getByRole('button', { name: 'Case document', exact: true }).click();
      await page.getByRole('button', { name: '2 Visit verification', exact: true }).click();
      assert.equal(await visit.inputValue(), '2026-12-09');
    },
  );
