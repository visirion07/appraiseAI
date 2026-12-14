import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { renderReport } from '../src/pdf.js';
import { startCase, form, photos } from './fixtures.js';
test('generates a multi-page PDF from the selected frozen inspection, with usable metadata', async () => {
  const c = startCase();
  c.submissions.push({
    version: 1,
    actor: 'field',
    time: '2026-12-11T09:00:00Z',
    form: { ...form, notes: 'Observed at visit. '.repeat(65) },
    evidence: photos,
  });
  const r = {
    version: 2,
    submission: 1,
    time: '2026-12-11T10:00:00Z',
    actor: 'office',
    area: '1450',
    unit: 'sq ft',
    basis: form.basis,
    conclusions: 'Property inspection reviewed.',
  };
  const data = await renderReport('Northstar', c, r);
  const pdf = await PDFDocument.load(data);
  assert.match(pdf.getTitle(), /VAL-24.*v2/);
  assert.ok(pdf.getPageCount() >= 2);
});
