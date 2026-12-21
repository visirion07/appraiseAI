import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import {
  normalizeReportDocument,
  reportDocumentText,
  tableBlock,
  textBlock,
} from '../../src/report-document.js';
import { reportDefinition } from '../../src/pdf.js';

// Exercise browser selection, table transactions and paste against the real report editor.
test(
  'the officer can change a heading, format a table value, add a row and reopen the same rich document',
  { timeout: 45000 },
  async (t) => {
    const initial = {
      type: 'doc',
      content: [
        textBlock('Inspection report', 1),
        textBlock('Recorded quantities', 2),
        tableBlock(['Basis', 'Area'], [['Survey', '1,320 sq ft']]),
      ],
    };
    const built = await build({
      stdin: {
        loader: 'jsx',
        resolveDir: process.cwd(),
        contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {ReportEditor} from './ui/report-editor.jsx';
      const doc=JSON.parse(localStorage.getItem('saved')) || ${JSON.stringify(initial)};
      let current=doc;
      createRoot(document.body.appendChild(document.createElement('main'))).render(<>
        <ReportEditor initialDocument={doc} editable onChange={d=>current=d}/>
        <button onClick={()=>localStorage.setItem('saved',JSON.stringify(current))}>Save draft</button>
      </>);
    `,
      },
      alias: { 'appraise-host': path.resolve('scripts/local-host.js') },
      bundle: true,
      write: false,
      format: 'iife',
      outdir: 'qa',
      entryNames: 'document',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const executablePath =
      process.env.CHROME_PATH ||
      [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ].find(existsSync);
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://report.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('.js') || url.pathname.endsWith('.css')) {
        const file = built.outputFiles.find((f) => f.path.endsWith(url.pathname));
        return route.fulfill({
          body: Buffer.from(file.contents),
          contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css',
        });
      }
      return route.fulfill({
        body: '<!doctype html><link rel="stylesheet" href="/document.css"><body><script defer src="/document.js"></script></body>',
        contentType: 'text/html',
      });
    });
    await page.goto('http://report.test/');
    assert.deepEqual(errors, []);
    const doc = page.getByRole('textbox', { name: 'Report working document' }),
      button = (name) => page.getByRole('button', { name, exact: true });
    async function selectLine(locator) {
      await locator.click();
      await locator.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.querySelector('p') || el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    }
    async function line(locator, text) {
      await selectLine(locator);
      await page.keyboard.insertText(text);
    }
    await line(doc.getByRole('heading', { name: 'Inspection report' }), 'Officer working copy');
    const cell = doc.locator('tr').nth(1).locator('td').nth(1);
    assert.equal(await cell.innerText(), '1,320 sq ft');
    await line(cell, '1,450 sq ft');
    assert.equal(await cell.innerText(), '1,450 sq ft');
    await selectLine(cell);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), '1,450 sq ft');
    await button('Bold').click();
    assert.match(await doc.innerHTML(), /<strong>1,450 sq ft<\/strong>/);
    await button('Add row').click();
    assert.equal(await doc.getByRole('row').count(), 3);
    await button('Save draft').click();
    await page.reload();
    await doc.getByRole('heading', { name: 'Officer working copy' }).waitFor();
    assert.equal(await doc.locator('td strong').innerText(), '1,450 sq ft');
    assert.equal(await doc.getByRole('row').count(), 3);
    const saved = normalizeReportDocument(
      await page.evaluate(() => JSON.parse(localStorage.getItem('saved'))),
    );
    assert.match(reportDocumentText(saved), /Officer working copy[\s\S]*1,450 sq ft/);
    const pdfText = JSON.stringify(
      reportDefinition(saved, { key: 'VAL-77', version: 1, firm: 'Northstar' }).content,
    );
    assert.ok(pdfText.includes('1,450 sq ft') && !pdfText.includes('1,320 sq ft'));
    await page.evaluate(() => localStorage.setItem('saved', JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] })));
    await page.reload();
    assert.equal(await doc.getAttribute('aria-placeholder'), 'Start writing the valuation report');
    assert.equal(await doc.evaluate(el => getComputedStyle(el, '::before').content), '"Start writing the valuation report"');
    assert.equal((await doc.innerText()).trim(), '');
    await doc.fill('Officer observation');
    assert.equal(await doc.evaluate(el => getComputedStyle(el, '::before').content), 'none');
    await button('Save draft').click();
    assert.equal(reportDocumentText(await page.evaluate(() => JSON.parse(localStorage.getItem('saved')))).trim(), 'Officer observation');
  },
);
