import test from 'node:test';
import assert from 'node:assert/strict';
import { previewDownloads } from '../src/report-download.js';
import { readReportFile } from '../ui/report-download.js';

test('large draft downloads preserve one PDF snapshot and expire across edits or a different reader', async () => {
  const cache = new Map(),
    bytes = 'YWJj'.repeat(983000);
  const client = {
    get: (key) => cache.get(key),
    set: (key, value, opt) => {
      assert.deepEqual(opt.ttl, { value: 15, unit: 'MINUTES' });
      cache.set(key, value);
    },
  };
  const service = previewDownloads(client),
    scope = ['reviewer', 'case:20:921:pdf:2', 12];
  const first = await service.start(scope, bytes);
  assert.equal(first.parts, 2);
  const call = async (method, p) => {
    assert.equal(method, 'reportFile');
    return p.part
      ? service.part(scope, p.digest, p.part)
      : { ...first, name: 'VAL-921-v2-draft.pdf', revision: 12 };
  };
  const file = await readReportFile(call, '921', 2);
  assert.equal(file.base64, bytes);
  await assert.rejects(
    readReportFile(
      async (method, request) => {
        const response = await call(method, request);
        // Metadata is genuine but a subsequent piece changed in transit or storage.
        return request.part ? { ...response, base64: 'BBBB' + response.base64.slice(4) } : response;
      },
      '921',
      2,
    ),
    /integrity|changed/i,
  );
  await assert.rejects(
    service.part(['reviewer', 'case:20:921:pdf:2', 13], first.digest, 1),
    /changed|expired/,
  );
  await assert.rejects(
    service.part(['other', 'case:20:921:pdf:2', 12], first.digest, 1),
    /changed|expired/,
  );
  await assert.rejects(service.part(scope, first.digest, 2), /expired/);
  await assert.rejects(
    readReportFile(
      async (m, p) => (p.part ? { ...first, part: 1, digest: 'replaced' } : first),
      '921',
      2,
    ),
    /changed/,
  );
  cache.clear();
  await assert.rejects(service.part(scope, first.digest, 1), /expired/);
  assert.deepEqual(await service.start(scope, 'YWJj'), { base64: 'YWJj' });
});
