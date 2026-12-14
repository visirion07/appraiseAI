import test from 'node:test';
import assert from 'node:assert/strict';
import { readSources, readPage, readHistory } from '../src/sources.js';
const doc = (lines) => ({
  type: 'doc',
  content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});
test('Confluence policy extracts explicit categories, preserves its revision, and returns readable text', () => {
  const p = readPage(
    {
      id: '77',
      title: 'Bank guideline',
      version: { number: 3 },
      body: {
        atlas_doc_format: {
          value: JSON.stringify(doc(['Confirm consent', 'Required photo: Roof detail'])),
        },
      },
    },
    'bank',
  );
  assert.deepEqual(p.photos, ['Roof detail']);
  assert.match(p.source.href, /77$/);
  assert.equal(p.source.version, 3);
});
test('a historical record has its own property identity, area type, units and method', () => {
  const h = readHistory(
    {
      key: 'VAL-19',
      updated: 'now',
      description: doc([
        'Property ID: A/42',
        'Area type: Built-up area',
        'Area: 1320',
        'Unit: sq ft',
        'Measurement basis: Physical measurement',
      ]),
    },
    null,
  );
  assert.equal(h.area, '1320');
  assert.equal(h.propertyId, 'A/42');
});
test('a requester can scope interior photo requirements to residential templates', () => {
  const page = {
    id: '9',
    title: 'Policy',
    version: { number: 1 },
    body: {
      atlas_doc_format: {
        value: doc([
          'Required photo: Approach road',
          'Required photo [Apartment, Independent house]: Bedroom',
        ]),
      },
    },
  };
  assert.deepEqual(readPage(page, 'bank', 'Vacant land').photos, ['Approach road']);
  assert.deepEqual(readPage(page, 'bank', 'Apartment').photos, ['Approach road', 'Bedroom']);
});
test('inaccessible sources return a gap without exposing page titles or historical fields', async () => {
  const fail = async () => {
    throw Error('secret source title');
  };
  const pack = await readSources(
    { sopPage: '77', historyKey: 'VAL-19' },
    { page: fail, issue: fail },
    { read: fail },
  );
  assert.deepEqual(pack, {
    pages: [{ role: 'sop', unavailable: true }],
    history: { unavailable: true },
  });
});
