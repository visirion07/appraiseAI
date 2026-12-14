import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fixture } from '../scripts/fixture.js';
import { seedFirmDemo } from '../scripts/seed-firm-demo.js';
import { makeService } from '../src/service.js';
import { reportDocumentText } from '../src/report-document.js';
import { valuationDraft } from '../src/valuation/draft.js';

test('the Juniper officer demo goes through both drafting tasks with the two published formats and accessible exhibits', async () => {
  const site = fixture(),
    issueId = await seedFirmDemo(site);
  const ctx = { projectId: '20', accountId: 'office' },
    api = site.api('office');
  const { record, issue } = await makeService(api, site.store).detail(ctx, { issueId });
  const c = record.data;
  assert.equal(c.key, 'VAL-7');
  assert.equal(c.intake.bank, 'Meridian Bank');
  assert.equal(c.intake.branch, 'Format pipeline demo');
  assert.equal(c.caseFormat.pageId, '4030478');
  assert.equal(c.reportFormat.pageId, '4194305');
  assert.equal(c.casePreparation.state, 'ready');
  assert.equal(c.reportRequest.state, 'ready');
  assert.equal(c.status, 'Report review');
  assert.equal(issue.assignee, 'office');
  assert.equal(c.submissions.length, 1);
  assert.equal(c.submissions[0].actor, 'field');
  assert.equal(c.submissions[0].fieldCheck.passed, true);
  const handoff = c.submissions[0].form.handoff;
  const roof = c.caseFormat.fields.find((f) => f.label === 'Roof access');
  const answer = handoff.formatAnswers[roof.key];
  assert.match(answer, /internal stair/i);
  const report = c.reports[0],
    text = reportDocumentText(report.document);
  assert.equal(report.editable, true);
  assert.equal(report.origin, 'rovo');
  assert.ok(text.includes(answer));
  for (const title of c.reportFormat.sections) assert.ok(text.includes(title), title);
  assert.ok(text.includes('1,450 sq ft'));
  assert.ok(!text.includes('{{'));
  const exhibits = c.submissions[0].evidence;
  assert.equal(exhibits.filter((e) => e.mime === 'image/jpeg').length, 10);
  const images = exhibits
    .filter((e) => e.mime === 'image/jpeg')
    .map((e) => site.files.get('attachment:' + e.id).base64);
  assert.equal(new Set(images).size, 10);
  assert.ok(images.every((image) => image.length > 1000));
  assert.ok(handoff.sources.every((s) => exhibits.some((e) => e.id === s.attachmentId)));
  assert.equal(valuationDraft(c, c.submissions[0]).indications[0].number, '5760000');
  const pages = JSON.parse(
    await readFile(new URL('../scripts/fixtures/juniper/formats.json', import.meta.url), 'utf8'),
  );
  for (const page of pages) assert.deepEqual(await api.page(page.id), page);
  const file = await makeService(api, site.store).reportFile(ctx, { issueId, version: 1 });
  const bytes = Buffer.from(file.base64, 'base64');
  assert.equal(bytes.toString('latin1').match(/\/Subtype\s*\/Image\b/g)?.length, 10);
  const loading = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise,
      content = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      content.push((await page.getTextContent()).items.map((item) => item.str).join(' '));
    }
    assert.match(content.join('\n'), /Reached via the internal stair/);
    assert.match(content.join('\n'), /Juniper engagement particulars/);
  } finally {
    await loading.destroy();
  }
});
