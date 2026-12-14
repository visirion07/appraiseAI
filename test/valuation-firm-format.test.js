import test from 'node:test';
import assert from 'node:assert/strict';
import { fillFirmDocument, readFormat } from '../src/formats.js';
import { normalizeReportDocument, reportDocumentText } from '../src/report-document.js';
import { valuationDraft } from '../src/valuation/draft.js';
import { form, photos, startCase } from './fixtures.js';

const p = (text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const heading = (text) => ({
  type: 'heading',
  attrs: { level: 2 },
  content: [{ type: 'text', text }],
});
const cell = (text) => ({ type: 'tableCell', content: [p(text)] });
const row = (...cells) => ({ type: 'tableRow', content: cells.map(cell) });
function setup(content) {
  const format = readFormat(
    {
      id: '31',
      title: 'Signed-off firm format',
      version: { number: 7 },
      body: { atlas_doc_format: { value: { type: 'doc', content } } },
    },
    'report',
  );
  const c = startCase(),
    r = {
      submission: 1,
      version: 1,
      time: '2026-12-11',
      conclusions: 'Original narrative',
      area: '1450',
      unit: 'sq ft',
    };
  c.caseFormat = { fields: [{ key: 'firm_parking', label: 'Parking inspection' }] };
  c.submissions = [
    {
      version: 1,
      actor: 'field',
      time: '2026-12-10',
      form: {
        ...form,
        handoff: {
          formatAnswers: { firm_parking: 'Allocated space A2' },
          sources: [
            {
              id: 'D-1',
              title: 'Site title deed',
              locator: 'Folio 18',
              availability: 'copy',
              kind: 'deed',
              attachmentId: '681',
            },
          ],
        },
      },
      evidence: [
        photos[0],
        {
          id: '19',
          name: 'site plan.pdf',
          category: 'Document',
          caption: 'Survey page 2',
          mime: 'application/pdf',
        },
      ],
    },
  ];
  const source = valuationDraft(c, c.submissions[0]);
  const draft = fillFirmDocument(
    format,
    c,
    r,
    { 'Officer comments': 'Found 130 sq ft extension.' },
    source,
  );
  return { format, doc: normalizeReportDocument(draft) };
}

test('pinned Confluence format fills bounded rich placeholders, repeated evidence rows and author-defined tables', () => {
  const split = {
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Borrower ' },
      { type: 'text', text: '{{ap', marks: [{ type: 'strong' }] },
      { type: 'text', text: 'plicant}} and property {{case.address}}' },
    ],
  };
  const { format, doc } = setup([
    heading('Engagement'),
    split,
    p('{{Parking inspection}}'),
    heading('Boundaries'),
    {
      type: 'table',
      content: [
        row('Direction', 'Property record', 'Site observation'),
        row('{{row.boundaries.1}}', '{{row.boundaries.2}}', '{{row.boundaries.4}}'),
      ],
    },
    heading('Working'),
    p('{{table.areas}}'),
    p('Market amount · {{market}}'),
    p('Unmapped item · {{custom review remark}}'),
    heading('Officer comments'),
    p('{{section}}'),
    heading('Evidence'),
    p('{{exhibits}}'),
    p('{{photos}}'),
  ]);
  const text = reportDocumentText(doc);
  assert.equal(doc.content[0].content[0].text, 'Engagement');
  assert.ok(
    doc.content[1].content.some(
      (n) => n.text === 'Example owner' && n.marks?.[0].type === 'strong',
    ),
  );
  for (const expected of [
    '42 Fictional Road',
    'Allocated space A2',
    'North',
    'South',
    'East',
    'West',
    'Component and area basis',
    '1450',
    'Market amount · Pending',
    'custom review remark',
    'Found 130 sq ft extension.',
    'site plan.pdf',
  ])
    assert.ok(text.includes(expected), expected);
  assert.ok(!text.includes('{{'));
  assert.equal(doc.content.find((n) => n.type === 'table').content.length, 5);
  assert.equal(doc.content.filter((n) => n.type === 'attachment_image').length, 1);
  const linked = JSON.stringify(doc).includes('/rest/api/3/attachment/content/19');
  assert.ok(linked);
  assert.ok(JSON.stringify(format.document).includes('{{row.boundaries'));
});

test('a firm template without exhibit slots retains the accepted originals as a report annex', () => {
  const { doc } = setup([heading('Review'), p('{{report narrative}}'), p('{{working}}')]);
  const text = reportDocumentText(doc);
  assert.ok(text.includes('Original narrative'));
  assert.ok(text.includes('Fair market value'));
  assert.ok(text.includes('site plan.pdf'));
  assert.ok(text.includes('Folio 18'));
  assert.ok(JSON.stringify(doc).includes('/rest/api/3/attachment/content/681'));
  assert.equal(doc.content.filter((n) => n.type === 'attachment_image').length, 1);
});

test('the editable report links to its exact recorded Confluence format and version once', () => {
  for (const content of [
    [heading('Cover'), p('Format source · {{format source}}')],
    [heading('Cover'), p('{{report narrative}}')],
  ]) {
    const { doc, format } = setup(content);
    const links = [];
    const visit = (node) => {
      if (node.marks?.some((m) => m.type === 'link' && m.attrs.href === format.href))
        links.push(node.text);
      for (const child of node.content || []) visit(child);
    };
    visit(doc);
    assert.deepEqual(links, ['Signed-off firm format (version 7)']);
  }
});
