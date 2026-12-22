import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { startPreview } from '../../scripts/dev.mjs';
import { bundle } from '../../scripts/build.mjs';

function stopServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

test(
  'automatic assignment supports rejection, field completion of both documents and office review through filing',
  { timeout: 120000 },
  async (t) => {
    const { server, url } = await startPreview();
    t.after(() => stopServer(server));
    const executablePath =
      process.env.CHROME_PATH ||
      [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ].find(existsSync);
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 780 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    const button = (s, scope = page) => scope.getByRole('button', { name: s, exact: true });
    const act = async (id) => {
      await page.getByLabel('Preview identity').selectOption(id);
      await page.waitForLoadState('load');
    };
    const go = async (s) => {
      await button(s).click();
      await page.locator('.content[aria-busy="false"]').waitFor();
    };
    const fieldPanel = async () => {
      await go('VAL-24');
      await go('Case document');
    };
    await page.getByRole('heading', { name: 'Set up appraise.ai' }).waitFor();
    const brand = page.locator('header .wordmark img');
    assert.equal(await brand.count(), 1, 'The workspace header displays the app icon');
    await brand.evaluate((img) => img.decode());
    const primary = page.locator('button.primary').first();
    assert.equal(
      await primary.evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(14, 131, 121)',
    );
    assert.equal(await primary.evaluate((el) => getComputedStyle(el).color), 'rgb(255, 255, 255)');
    await page.getByRole('button', { name: /7.*Test and activate/i }).click();
    await go('Test and activate');
    await page.getByRole('heading', { name: 'Valuation workspace' }).waitFor();
    await act('office');
    const search = page.getByLabel('Search cases');
    assert.equal(await search.getAttribute('placeholder'), 'Case key or address');
    await search.fill('no matching case');
    await page.getByText('No cases match this search.').waitFor();
    await search.fill('');
    assert.ok(await search.evaluate((el) => el.matches(':placeholder-shown')));
    await go('Create valuation');
    const address = page.getByLabel('Property address');
    assert.equal(await address.getAttribute('placeholder'), 'Street address, locality and city');
    assert.equal(await address.inputValue(), '');
    assert.ok(await address.evaluate((el) => el.validity.valueMissing));
    const due = page.getByLabel('Due date', { exact: true });
    const dueHint = page.getByText('Choose a due date', { exact: true });
    assert.equal(await due.getAttribute('type'), 'date');
    assert.ok(await dueHint.isVisible());
    await due.focus();
    assert.equal(await dueHint.isVisible(), false);
    await address.focus();
    assert.ok(await dueHint.isVisible());
    assert.equal(await page.getByLabel('Valuation family').locator('option:checked').innerText(), 'As supplied at intake');
    assert.ok(await page.locator('.grid input[type=text], .grid textarea').evaluateAll(
      (fields) => fields.length > 0 && fields.every((el) => el.placeholder.trim()),
    ));
    await go('Use fictional request');
    assert.equal(await address.evaluate((el) => el.matches(':placeholder-shown')), false);
    const priorValuation = page.getByLabel('Historical Jira issue key');
    assert.equal(await priorValuation.inputValue(), '');
    await priorValuation.fill('VAL-19');
    await go('Mark ready for processing');
    await page.locator('.summaryline').getByText('Assigned', { exact: true }).waitFor();
    await act('field');
    await fieldPanel();
    await page.getByText('Reject assignment', { exact: true }).click();
    await page.getByLabel('Reason for rejection').fill('Unable to attend on this date.');
    await go('Return to office');
    await page.getByText('Assignment rejected. The office has received your reason.').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    await act('office');
    await go('Review queue');
    await go('VAL-24');
    await page.getByText(/Rejection reason.*Unable to attend/).waitFor();
    await go('Mark ready for processing');
    await act('field');
    await page.setViewportSize({ width: 390, height: 844 });
    await fieldPanel();
    await go('Accept and start inspection');
    await go('Load fictional inspection');
    await page.getByRole('button', { name: /6.*Documents and observations/ }).click();
    const original = Buffer.alloc(1200000, 32);
    original.write('%PDF-1.7');
    const nativeUpload = await fetch(url + '/preview-upload/24', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/pdf',
        'X-Preview-Actor': 'field',
        'X-File-Name': 'native-survey.pdf',
      },
      body: original,
    });
    assert.equal(nativeUpload.status, 200);
    await go('Refresh');
    await page
      .getByLabel('Use Jira attachment for Supporting document')
      .getByRole('option', { name: 'native-survey.pdf' })
      .waitFor({ state: 'attached' });
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'Survey exhibit.pdf', mimeType: 'application/pdf', buffer: original });
    await button('Survey exhibit.pdf').waitFor();
    assert.equal(await button('Acceptance review').count(), 0);
    assert.equal(await button('Submit').count(), 0);
    const checkData = button('Check data');
    assert.equal(await checkData.isEnabled(), true);
    await go('Check data');
    await page.getByRole('heading', { name: 'Required photographs missing' }).waitFor();
    await page.getByText('Living room, Bedroom', { exact: true }).waitFor();
    assert.equal(await checkData.isDisabled(), true, 'an unchanged failed check is disabled');
    assert.equal(await button('Submit').count(), 0);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'field layout fits a phone',
    );
    const capture = process.env.APPRAISE_QA_DIR;
    if (capture) {
      await mkdir(capture, { recursive: true });
      await page.screenshot({ path: path.join(capture, 'mobile-data-checks.png'), fullPage: true });
    }
    await go('5 Photographs');
    assert.equal(await checkData.isDisabled(), true);
    const caption = page.getByLabel(/^Caption for /).first();
    const checkedCaption = await caption.inputValue();
    await caption.fill(checkedCaption + ' with a note');
    assert.equal(await checkData.isEnabled(), true);
    await caption.fill(checkedCaption);
    assert.equal(await checkData.isDisabled(), true, 'undoing an evidence edit restores the check');
    for (const category of ['Living room', 'Bedroom']) {
      const group = page
        .locator('.exhibit')
        .filter({ has: page.getByRole('heading', { name: category, exact: true }) });
      await group.locator('input[type=file]').setInputFiles({
        name: category + '.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMIcAAAAASUVORK5CYII=',
          'base64',
        ),
      });
      await button(category + '.png', group).waitFor();
    }
    await go('7 Data checks');
    await page
      .getByLabel('Measurement explanation')
      .fill('The first-floor extension contributed the measured 130 sq ft.');
    assert.equal(await button('Submit').count(), 0);
    assert.equal(await checkData.isEnabled(), true);
    let finishRequest;
    const pending = new Promise((resolve) => {
      finishRequest = resolve;
    });
    await page.route(
      '**/rpc/change',
      async (route) => {
        await pending;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await checkData.click();
      await page.locator('button:disabled').filter({ hasText: 'Checking data…' }).waitFor();
      assert.equal(await button('Submit').count(), 0);
    } finally {
      finishRequest();
    }
    await button('Submit').waitFor();
    const receipt = page.getByRole('status').filter({ hasText: 'Data checks passed' });
    const checkedAt = await receipt.locator('time').getAttribute('datetime');
    assert.ok(Number.isFinite(Date.parse(checkedAt)));
    assert.equal(await checkData.isDisabled(), true);
    await page.reload();
    await fieldPanel();
    assert.equal(await checkData.isDisabled(), true, 'a saved check disables the button on reopen');
    await button('Submit').waitFor();
    await go('7 Data checks');
    assert.equal(await receipt.locator('time').getAttribute('datetime'), checkedAt);
    const explanation = page.getByLabel('Measurement explanation');
    const checkedExplanation = await explanation.inputValue();
    await explanation.fill('The measured first-floor extension accounts for 130 sq ft.');
    assert.equal(await checkData.isEnabled(), true);
    assert.equal(await receipt.count(), 0);
    assert.equal(await button('Submit').count(), 0);
    await explanation.fill(checkedExplanation);
    assert.equal(await checkData.isDisabled(), true);
    assert.equal(await button('Submit').isEnabled(), true);
    await explanation.fill('The measured first-floor extension accounts for 130 sq ft.');
    assert.equal(await button('Submit').count(), 0);
    await page.route(
      '**/rpc/change',
      (route) => route.fulfill({ json: { ok: false, message: 'Could not reach Jira.' } }),
      { times: 1 },
    );
    await go('Check data');
    await page.getByRole('alert').filter({ hasText: 'Could not reach Jira.' }).waitFor();
    assert.equal(await checkData.isEnabled(), true, 'an unsuccessful request can be retried');
    assert.equal(await button('Submit').count(), 0);
    await go('Check data');
    await t.test(
      'field submission opens the report and sending it for review refreshes the native Jira ticket',
      async (subtest) => {
        const built = await bundle();
        const ticket = await browser.newPage();
        subtest.after(() => ticket.close());
        ticket.setDefaultTimeout(7000);
        async function rpc(name, payload) {
          const response = await fetch(url + '/rpc/' + name, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Preview-Actor': 'field',
              'X-Preview-Issue': '24',
            },
            body: JSON.stringify(payload),
          });
          return response.json();
        }
        let refreshes = 0;
        let rejectRefresh = false;
        let finishSubmit;
        const submitRequest = new Promise((resolve) => {
          finishSubmit = resolve;
        });
        const status = ticket.locator('#ticket-status');
        await ticket.exposeFunction('testForgeBridge', async (method, args) => {
          if (method === 'invoke') {
            if (args.functionKey === 'change' && args.payload.command === 'sendForReview') {
              const result = await rpc('change', args.payload);
              assert.equal(result.ok, true);
              return { ok: false, message: 'The office handoff response was lost.' };
            }
            if (args.functionKey !== 'change' || args.payload.command !== 'submit')
              return rpc(args.functionKey, args.payload);
            await submitRequest;
            const result = await rpc(args.functionKey, args.payload);
            assert.equal(result.ok, true);
            return { ok: false, message: 'The submission response was lost.' };
          }
          assert.equal(method, 'refresh');
          refreshes++;
          if (rejectRefresh) return false;
          const fresh = await rpc('detail', { issueId: '24' });
          await status.evaluate((el, value) => {
            el.textContent = value;
          }, fresh.data.issue.statusName);
          return true;
        });
        await ticket.route('**/test-panel.js', (route) =>
          route.fulfill({ path: path.join(built, 'workspace.js') }),
        );
        await ticket.route('**/test-ticket', (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: `<p id="ticket-status">Data collection</p><iframe title="Appraisal case"
          srcdoc='<div id="root"></div><script>window.__bridge = {callBridge: window.testForgeBridge}</script><script src="/test-panel.js"></script>'></iframe>`,
          }),
        );
        await ticket.goto(url + '/test-ticket');
        const panel = ticket.frameLocator('iframe[title="Appraisal case"]');
        await button('Case document', panel).click();
        try {
          await button('Submit', panel).click();
          await panel.locator('button:disabled').filter({ hasText: 'Submitting…' }).waitFor();
          assert.equal(await status.textContent(), 'Data collection');
        } finally {
          finishSubmit();
        }
        await panel.getByRole('status').filter({ hasText: 'Case document v1 submitted' }).waitFor();
        await panel.locator('.content[aria-busy="false"]').waitFor();
        assert.equal(await panel.getByRole('alert').count(), 0);
        assert.equal(await button('Submit', panel).count(), 0);
        assert.equal(refreshes, 0);
        const working = panel.getByRole('textbox', { name: 'Report working document' });
        await working.locator('h1').first().click();
        await ticket.keyboard.press('End');
        await ticket.keyboard.type(' - completed on site');
        await button('Save draft', panel).click();
        await panel.locator('.content[aria-busy="false"]').waitFor();
        assert.equal(await button('Send to office for review', panel).isDisabled(), true);
        for (const box of await panel.locator('fieldset input[type=checkbox]').all()) await box.check();
        await button('Send to office for review', panel).click();
        await status.filter({ hasText: 'Report review' }).waitFor();
        await panel.locator('.content[aria-busy="false"]').waitFor();
        assert.equal(refreshes, 1);
        assert.equal(await working.count(), 0);
        assert.equal(await panel.getByRole('alert').count(), 0);

        rejectRefresh = true;
        await button('Refresh', panel).click();
        await panel.getByRole('alert').filter({ hasText: 'Reload this Jira tab' }).waitFor();
        assert.equal(await button('Submit', panel).count(), 0);
      },
    );
    await go('Refresh');
    await page.locator('.summaryline').getByText('Report review', { exact: true }).waitFor();
    assert.equal(await button('Submit').count(), 0);
    assert.equal(await page.locator('summary').filter({ hasText: 'Inspection v1' }).count(), 1);
    await go('Report');
    assert.equal(await page.getByRole('textbox',{name:'Report working document'}).count(), 0);
    assert.equal(await button('Submit report').count(), 0);
    await act('office');
    await go('Review queue');
    await go('VAL-24');
    const editor=page.getByRole('textbox',{name:'Report working document'});
    assert.match(await editor.innerText(), /completed on site/);
    assert.match(await editor.innerText(), /1450/);
    assert.ok(await editor.locator('table').count()>0);
    assert.equal(await button('Submit report').isDisabled(), true);
    await editor.locator('h1').first().click();
    await page.keyboard.press('End');
    await button('Bold').click();
    await page.keyboard.type(' - officer reviewed');
    await editor.locator('td p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' - corrected in the office');
    await go('Save draft');
    await go('Refresh');
    assert.match(await editor.locator('h1 strong').innerText(),/officer reviewed/);
    assert.match(await editor.locator('td').first().innerText(),/corrected in the office/);
    for (const box of await page.locator('.panel input[type=checkbox]').all()) await box.check();
    await go('Submit report');
    await page.locator('.summaryline').getByText('Submitted', { exact: true }).waitFor();
    assert.equal(await editor.count(), 0);
    await go('Get report PDF v1');
    const downloadLink = page.getByRole('link', { name: 'Download report v1', exact: true });
    assert.equal(await downloadLink.getAttribute('download'), 'VAL-24-v1.pdf');
    const pendingDownload = page.waitForEvent('download');
    await downloadLink.click();
    const file = await pendingDownload;
    if (capture) await file.saveAs(path.join(capture, 'sample-report.pdf'));
    assert.equal(file.suggestedFilename(), 'VAL-24-v1.pdf');
    const approvedBytes = await readFile(await file.path());
    assert.ok((await PDFDocument.load(approvedBytes)).getPageCount() >= 2);
    await act('office');
    await go('VAL-24');
    await go('Report');
    await page.getByLabel('Delivery reference').fill('BANK-RECEIPT-24');
    await go('Record report delivery');
    await page.getByText('I verified delivery and the supporting record').click();
    await go('Close case');
    await page
      .getByText('Case closed. Report versions and the delivery record are available for review.')
      .waitFor();
    await go('Activity');
    await page.getByText(/Delivery verified and case closed/).waitFor();
    await page.goto(url + '/?issue=24');
    await page.getByRole('heading', { name: '42, Vaishali Nagar, Jaipur' }).waitFor();
    await go('Sources');
    await button('Northstar inspection SOP · v1').waitFor();
    await button('VAL-19').waitFor();
    await t.test(
      'the closed report downloads intact from a sandboxed, cross-origin iframe',
      async (subtest) => {
        const host = createServer((_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            `<iframe title="Appraisal case" sandbox="allow-scripts allow-same-origin allow-downloads" src="${url}/?issue=24"></iframe>`,
          );
        });
        await new Promise((resolve, reject) => {
          host.once('error', reject);
          host.listen(0, '127.0.0.1', resolve);
        });
        subtest.after(() => stopServer(host));
        await page.goto('http://127.0.0.1:' + host.address().port);
        const embedded = page.frameLocator('iframe[title="Appraisal case"]');
        await button('Report', embedded).click();
        await button('Get report PDF v1', embedded).click();
        const archivedDownload = page.waitForEvent('download', { timeout: 7000 });
        await embedded.getByRole('link', { name: 'Download report v1' }).click();
        const archive = await archivedDownload;
        assert.equal(archive.suggestedFilename(), 'VAL-24-v1.pdf');
        assert.deepEqual(await readFile(await archive.path()), approvedBytes);
      },
    );
    assert.deepEqual(errors, []);
  },
);
