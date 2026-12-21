import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { renderReport, reportDefinition } from '../src/pdf.js';
import { tableBlock, textBlock } from '../src/report-document.js';

const meta = {
  key: 'VAL-24',
  version: 2,
  firm: 'Northstar',
  createdAt: '2026-12-11T10:00:00Z',
  siteUrl: 'https://example.atlassian.net',
};
const doc = {
  type: 'doc',
  content: [
    textBlock('Officer’s edited report', 1),
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'Scope revised',
          marks: [{ type: 'strong' }, { type: 'em' }, { type: 'underline' }],
        },
      ],
    },
    tableBlock(
      ['Item', 'Officer-adopted value'],
      [
        ['Plot 42', '₹ 10,000'],
        ['नाम', 'जयपुर'],
      ],
    ),
    {
      type: 'bullet_list',
      content: [
        {
          type: 'list_item',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Source exhibit',
                  marks: [{ type: 'link', attrs: { href: '/rest/api/3/attachment/content/42' } }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

test('PDF conversion uses only officer-authored content, preserving section order, typography, tables and source links', async () => {
  const def = reportDefinition(doc, meta);
  assert.equal(def.content.length, 4);
  const working = JSON.stringify(def.content);
  for (const value of [
    'Officer’s edited report',
    'Scope revised',
    'Officer-adopted value',
    '₹',
    'जयपुर',
    'https://example.atlassian.net/rest/api/3/attachment/content/42',
  ])
    assert.ok(working.includes(value), value);
  assert.equal(def.content[1].text[0].bold, true);
  assert.equal(def.content[1].text[0].italics, true);
  assert.equal(def.content[1].text[0].decoration, 'underline');
  assert.equal(def.content[2].table.body.length, 3);
  assert.equal(def.content[0].color, '#134e4a');
  assert.equal(def.content[2].table.body[0][0].fillColor, '#f0fdfa');
  assert.equal(def.content[3].ul.length, 1);
  const pdf = await PDFDocument.load(await renderReport(doc, meta));
  assert.match(pdf.getTitle(), /VAL-24.*v2/);
});

test('long edited reports paginate and missing source images explicitly identify the unresolved exhibit', async () => {
  const doc = {
    type: 'doc',
    content: Array.from({ length: 60 }, (_, n) =>
      textBlock('Observation ' + n + ' - ' + 'Ground-floor measurement. '.repeat(8)),
    ),
  };
  const pdf = await PDFDocument.load(await renderReport(doc, meta));
  assert.ok(pdf.getPageCount() >= 2);
  const exhibit = {
    type: 'doc',
    content: [{ type: 'attachment_image', attrs: { id: '42', alt: 'Site overview' } }],
  };
  await assert.rejects(renderReport(exhibit, meta), /42|Site overview/);
});
