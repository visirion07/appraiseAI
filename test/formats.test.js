import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFormats, selectFormat, readFormat, fillFirmDocument } from '../src/formats.js';

const text = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const heading = (name) => ({ type: 'heading', attrs: { level: 2 }, content: [text(name)] });
const cell = (s) => ({ type: 'tableCell', content: [p(...(s ? [text(s)] : []))] });
const page = (content) => ({
  id: '501',
  title: 'City Bank form',
  version: { number: 7 },
  body: { atlas_doc_format: { value: JSON.stringify({ type: 'doc', version: 1, content }) } },
});
const intake = { bank: 'City Bank', branch: 'Jaipur', type: 'Apartment', program: 'Home loan' };
test('a firm default and an exact requester, branch, program and property rule route independently for each document', () => {
  const rules = normalizeFormats([
    { kind: 'case', pageId: '1' },
    { kind: 'report', pageId: '2' },
    { kind: 'report', pageId: '3', requester: 'City Bank' },
    {
      kind: 'report',
      pageId: '4',
      requester: 'City Bank',
      branch: 'Jaipur',
      program: 'home loan',
      propertyType: 'Apartment',
    },
  ]);
  assert.equal(selectFormat(rules, 'case', intake).pageId, '1');
  assert.equal(selectFormat(rules, 'report', intake).pageId, '4');
  assert.equal(selectFormat(rules, 'report', { ...intake, branch: 'Delhi' }).pageId, '3');
  assert.equal(selectFormat(rules, 'report', { ...intake, bank: 'Other' }).pageId, '2');
  assert.throws(() => normalizeFormats([rules[0], { ...rules[0], pageId: '2' }]), /same scope/i);
  assert.throws(
    () =>
      selectFormat([rules[2], { kind: 'report', pageId: '5', branch: 'Jaipur' }], 'report', intake),
    /Ambiguous|equally specific/,
  );
});
test('published Confluence case questions and report layout carry their source revision into a working copy', () => {
  const registered = readFormat(
    page([
      heading('Site details'),
      p(text('Required: Roof access')),
      {
        type: 'table',
        content: [{ type: 'tableRow', content: [cell('Parking provision'), cell('')] }],
      },
    ]),
    'case',
  );
  assert.equal(registered.version, 7);
  assert.deepEqual(
    registered.fields.map((f) => [f.label, f.section, f.required]),
    [
      ['Roof access', 'Site details', true],
      ['Parking provision', 'Site details', false],
    ],
  );
  const format = readFormat(
    page([
      heading('Mandate'),
      p(text('Applicant {{applicant}}', [{ type: 'strong' }])),
      { type: 'table', content: [{ type: 'tableRow', content: [cell('Property'), cell('')] }] },
      heading('Inspection opinion'),
      p(text('{{section}}')),
      p(text('Office ref {{Internal ref}}')),
    ]),
    'report',
  );
  const c = {
    key: 'VAL-71',
    intake: { ...intake, applicant: 'Example Person', address: 'Unit 17' },
    form: {},
    submissions: [],
  };
  const doc = fillFirmDocument(
    format,
    c,
    { submission: 1, area: '88', unit: 'sq m' },
    { 'Inspection opinion': 'Measured at the visit.' },
    { sections: [] },
  );
  const json = JSON.stringify(doc);
  assert.equal(doc.content[0].content[0].text, 'Mandate');
  assert.equal(doc.content[1].content[0].marks[0].type, 'strong');
  for (const s of ['Example Person', 'Unit 17', 'Measured at the visit.', 'Internal ref'])
    assert.ok(json.includes(s), s);
  assert.ok(!json.includes('{{'));
  assert.match(JSON.stringify(format.document), /\{\{applicant\}\}/);
});
