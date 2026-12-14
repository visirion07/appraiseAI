import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

async function isolatedPreview(t, mode, viewport) {
  const { server, url } = await startPreview(0, mode);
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
  return { page, url };
}

test(
  'the field case retains its source register and the same skill is readable from Knowledge Brain',
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await isolatedPreview(t, true, { width: 390, height: 844 });
    await page.goto(url);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Knowledge Brain').click();
    await page.getByText('Read the field and valuation knowledge sources', { exact: true }).click();
    await page.getByLabel('Knowledge source').selectOption('case-template');
    assert.match(await page.locator('.skill-text').innerText(), /Evidence register/);
    await page.goto(url + '/?issue=24');
    await page.getByLabel('Preview identity').selectOption('field');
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
