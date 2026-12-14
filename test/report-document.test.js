import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeReportDocument,
  reportDocumentText,
  tableBlock,
  textBlock,
} from '../src/report-document.js';

test('the saved working document preserves formatted sections, schedules, sources and exhibits in order', () => {
  const link = {
    type: 'text',
    text: 'Survey p. 2',
    marks: [{ type: 'link', attrs: { href: '/rest/api/3/attachment/content/71' } }],
  };
  const doc = normalizeReportDocument({
    type: 'doc',
    content: [
      textBlock('Edited valuation', 1),
      tableBlock(['Adopted area', 'Source'], [['1,450 sq ft', [link]]]),
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Officer’s opinion', marks: [{ type: 'strong' }, { type: 'em' }] },
        ],
      },
      { type: 'attachment_image', attrs: { id: '71', alt: 'Northern boundary' } },
    ],
  });
  assert.deepEqual(normalizeReportDocument(doc), doc);
  assert.deepEqual(
    doc.content.map((n) => n.type),
    ['heading', 'table', 'paragraph', 'attachment_image'],
  );
  assert.match(
    reportDocumentText(doc),
    /Edited valuation[\s\S]*1,450 sq ft[\s\S]*Survey p\. 2[\s\S]*Officer’s opinion[\s\S]*Northern boundary/,
  );
  assert.deepEqual(doc.content[1].content[1].content[1].content[0].content[0].marks, link.marks);
  assert.equal(
    reportDocumentText({
      type: 'doc',
      content: [{ type: 'attachment_image', attrs: { id: '73' } }],
    }),
    'Exhibit 73',
  );
});

test('the editor and server share document validation and reject unsafe links, images, junk attributes and malformed tables', () => {
  const invalid = [
    { type: 'heading', attrs: { level: 9 } },
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'title',
          marks: [{ type: 'link', attrs: { href: 'javascript:noop' } }],
        },
      ],
    },
    { type: 'attachment_image', attrs: { id: 'https://other.example/image', alt: 'Photo' } },
    { type: 'paragraph', attrs: { style: 'some arbitrary HTML' } },
    tableBlock(['Area', 'Unit'], [['one cell']]),
  ];
  for (const node of invalid)
    assert.throws(() => normalizeReportDocument({ type: 'doc', content: [node] }));
});

test('firm report tables preserve merged headers and formatted lists inside cells', () => {
  const table = tableBlock([], [['Group'], ['Reference', 'Observations']]);
  table.content[0].content[0].attrs = { colspan: 2 };
  table.content[1].content[1].content = [
    {
      type: 'bullet_list',
      content: [{ type: 'list_item', content: [textBlock('Check east boundary')] }],
    },
  ];
  const doc = normalizeReportDocument({ type: 'doc', content: [table] });
  assert.equal(doc.content[0].content[0].content[0].attrs.colspan, 2);
  assert.equal(doc.content[0].content[1].content[1].content[0].type, 'bullet_list');
});
