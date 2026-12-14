import test from 'node:test';
import assert from 'node:assert/strict';
import { fillFirmDocument, readFormat } from '../src/formats.js';
import { normalizeReportDocument, reportDocumentText } from '../src/report-document.js';
import { valuationDraft } from '../src/valuation/draft.js';
import { routeReport } from '../src/drafting.js';
import { form, photos, startCase } from './fixtures.js';

const p = (text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const heading = (text) => ({
  type: 'heading',
  attrs: { level: 2 },
  content: [{ type: 'text', text }],
});
const cell = (text) => ({ type: 'tableCell', content: [p(text)] });
const row = (...cells) => ({ type: 'tableRow', content: cells.map(cell) });
test('a published date label uses the accepted visit and engagement effective dates independently', () => {
  const { format } = setup([
    heading('Engagement dates'),
    {
      type: 'table',
      content: [row('Inspection date', ''), row('Effective valuation date', '')],
    },
    p('{{Field visit date}} / {{Effective date}}'),
  ]);
  const c = startCase(),
    r = { submission: 1, version: 1 };
  c.intake.effectiveDate = '2026-12-11';
  c.form.visitDate = '2026-12-13';
  c.submissions = [{ version: 1, form: { visitDate: '2026-12-09' } }];
  const populated = fillFirmDocument(format, c, r);
  assert.match(reportDocumentText(populated), /2026-12-09 \/ 2026-12-11/);
  assert.equal(populated.content[1].content[0].content[1].content[0].content[0].text, '2026-12-09');
  assert.equal(populated.content[1].content[1].content[1].content[0].content[0].text, '2026-12-11');
  delete c.submissions[0].form.visitDate;
  delete c.intake.effectiveDate;
  const gaps = reportDocumentText(fillFirmDocument(format, c, r));
  assert.match(gaps, /Pending officer input \(Field visit date\)/);
  assert.match(gaps, /Pending officer input \(Effective date\)/);
  assert.doesNotMatch(gaps, /2026-12-13/);
});
test('firm questions and observations cannot supply an official date when the date is present or missing', () => {
  const { format } = setup([
    heading('Dates'),
    { type: 'table', content: [row('Inspection date', ''), row('Effective valuation date', '')] },
    p('Field visit {{Field visit date}} · effective {{Effective date}}'),
    p('Recorded {{inspection.visitDate}} · {{case.effectiveDate}}'),
    p('Firm answers {{visit_note}} · {{formatAnswers.effective_date}}'),
  ]);
  const c = startCase(),
    r = { version: 1, submission: 1, time: '2026-12-14' };
  c.reportFormat = format;
  c.caseFormat = {
    fields: [
      { key: 'visit_note', label: 'Inspection date' },
      { key: 'effective_date', label: 'Effective date' },
    ],
  };
  c.intake.effectiveDate = '2026-12-11';
  c.form.visitDate = '2026-12-12';
  c.submissions = [
    {
      version: 1,
      actor: 'field',
      time: '2026-12-14',
      evidence: [],
      form: {
        ...form,
        visitDate: '2026-12-09',
        handoff: {
          formatAnswers: {
            visit_note: 'Ask the inspector about access',
            effective_date: 'Ask the branch about instructions',
          },
          observations: [
            'Field visit date',
            'Effective valuation date',
            'inspection.visitDate',
            'case.effectiveDate',
          ].map((item) => ({ item, observed: 'An unverified statement' })),
        },
      },
    },
  ];
  const read = () => routeReport(c, r);
  const pair = (doc) => doc.content[1].content.map((r) => r.content[1].content[0].content[0].text);
  const supplied = read();
  assert.deepEqual(pair(supplied), ['2026-12-09', '2026-12-11']);
  assert.match(reportDocumentText(supplied), /Field visit 2026-12-09 · effective 2026-12-11/);
  assert.match(reportDocumentText(supplied), /Recorded 2026-12-09 · 2026-12-11/);
  const notes = 'Firm answers Ask the inspector about access · Ask the branch about instructions';
  assert.ok(reportDocumentText(supplied).includes(notes));
  delete c.intake.effectiveDate;
  delete c.submissions[0].form.visitDate;
  const absent = read();
  assert.deepEqual(pair(absent), [
    'Pending officer input (Inspection date)',
    'Pending officer input (Effective valuation date)',
  ]);
  const text = reportDocumentText(absent);
  assert.match(
    text,
    /Field visit Pending officer input \(Field visit date\) · effective Pending officer input \(Effective date\)/,
  );
  assert.match(
    text,
    /Recorded Pending officer input \(inspection.visitDate\) · Pending officer input \(case.effectiveDate\)/,
  );
  assert.ok(text.includes(notes));
});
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
