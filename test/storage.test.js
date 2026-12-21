import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore } from '../src/store.js';
import { makeService } from '../src/service.js';
import { readReportFile } from '../ui/report-download.js';
import { fixture } from '../scripts/fixture.js';
import { config, startCase, form } from './fixtures.js';

function memoryKvs() {
  const rows = new Map();
  let fail = false;
  return {
    rows,
    failNext() {
      fail = true;
    },
    entity: () => ({ get: async (key) => structuredClone(rows.get(key)) }),
    get: async (key) => rows.get(key),
    batchGet: async (keys) => ({
      successfulKeys: keys.map(({ key }) => ({ key, value: structuredClone(rows.get(key)) })),
      failedKeys: [],
    }),
    transact() {
      const writes = [];
      return {
        set(key, value, options) {
          writes.push({ key, value, conditions: options?.conditions });
          return this;
        },
        check(key, options) {
          writes.push({ key, checkOnly: true, conditions: options.conditions });
          return this;
        },
        delete(key) {
          writes.push({ key, remove: true });
          return this;
        },
        async execute() {
          if (fail) {
            fail = false;
            throw Error('transaction failed');
          }
          for (const { key, conditions } of writes) {
            for (const { property, condition, values } of conditions?.filters() || []) {
              const actual = rows.get(key)?.[property];
              if (condition === 'NOT_EXISTS' ? actual !== undefined : actual !== values[0])
                throw Error('transaction condition failed');
            }
          }
          for (const { key, value, remove, checkOnly } of writes) {
            if (remove) rows.delete(key);
            else if (!checkOnly) rows.set(key, structuredClone(value));
          }
        },
      };
    },
  };
}
test('a case assignment and its Rovo inbox commit together only if the source roster is still current', async () => {
  const store = makeStore(memoryKvs());
  const key = 'case:20:100',
    inbox = key + ':rovo:case-v1',
    roster = 'config:20';
  const initial = startCase();
  await store.write(roster, 0, config);
  await store.write(key, 0, initial);
  await store.write(inbox, 0, { response: 'Rovo brief', time: 'now' });
  await store.write(roster, 1, config);
  const save = (expected) =>
    store.write(key, 1, { ...initial, officeOwner: 'new-owner' }, undefined, inbox, [
      { key: roster, expected, checkOnly: true },
    ]);
  await assert.rejects(save(1), /Another update/);
  assert.equal((await store.read(inbox)).data.response, 'Rovo brief');
  assert.equal((await store.read(key)).data.officeOwner, initial.officeOwner);
  await save(2);
  assert.equal(await store.read(inbox), undefined);
  assert.equal((await store.read(key)).data.officeOwner, 'new-owner');
  assert.equal((await store.read(roster)).revision, 2);
});
test('case history grows beyond one entity while each immutable inspection and audit event remains readable', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    c = startCase(),
    key = 'case:20:100';
  await store.write(key, 0, c);
  for (let i = 1; i <= 45; i++) {
    c.submissions.push({
      version: i,
      form: { ...form, notes: 'A long observation. '.repeat(380) },
      evidence: [],
    });
    c.audit.push({ event: 'Inspection ' + i, actor: 'field', time: 'now' });
    await store.write(key, i, c);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(c)) > 240000);
  assert.deepEqual((await store.read(key)).data, c);
  const brief = await store.summary(key);
  assert.equal(brief.data.audit.at(-1).event, 'Inspection 45');
  assert.ok(Buffer.byteLength(JSON.stringify(client.rows.get(key))) < 20000);
});

function multilingualResponse() {
  let state = 11;
  return Array.from({ length: 96000 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(0x4e00 + ((state >>> 9) % 20000));
  }).join('');
}

test('a competing Rovo delivery stores one immutable multi-part Unicode response', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    key = 'case:20:100:rovo:1';
  const message = { time: '2026-12-14', response: multilingualResponse() };
  const alternative = { ...message, response: message.response + ' changed' };
  assert.ok(Buffer.byteLength(message.response) > 235000 && message.response.length < 105000);
  const attempts = await Promise.allSettled([
    store.write(key, 0, message),
    store.write(key, 0, alternative),
  ]);
  const winner = attempts.findIndex((r) => r.status === 'fulfilled');
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(attempts.find((r) => r.status === 'rejected').reason.message, /Another update/);
  assert.deepEqual((await store.read(key)).data, [message, alternative][winner]);
  assert.ok(client.rows.get(key).data.response.count > 1);
  assert.equal(client.rows.size, client.rows.get(key).data.response.count + 1);
  assert.ok([...client.rows.values()].every((v) => Buffer.byteLength(JSON.stringify(v)) < 235000));
  await assert.rejects(store.write(key, 1, alternative), /Another update/);
});

test('saving the adopted case and consuming its callback are atomic across failures and retries', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    key = 'case:20:100',
    inbox = key + ':rovo:1';
  const c = startCase(),
    message = { time: '2026-12-14', response: multilingualResponse() };
  await store.write(key, 0, c);
  await store.write(inbox, 0, message);
  c.audit.push({ event: 'Adopted the draft', actor: 'office', time: message.time });
  client.failNext();
  await assert.rejects(store.write(key, 1, c, undefined, inbox), /transaction failed/);
  assert.equal((await store.read(key)).revision, 1);
  assert.deepEqual((await store.read(inbox)).data, message);
  await assert.rejects(store.write(key, 1, c, undefined, 'case:20:101:rovo:1'), /belong/);
  await store.write(key, 1, c, undefined, inbox);
  assert.equal((await store.read(key)).revision, 2);
  assert.equal(await store.read(inbox), undefined);
  assert.ok(![...client.rows.keys()].some((k) => k.startsWith(inbox + ':blob:')));
  await assert.rejects(store.write(inbox, 0, message), /Another update/);
  await assert.rejects(store.write(key, 1, c, undefined, inbox), /Another update/);

  const legacy = key + ':rovo:case-v1';
  const old = { response: 'Earlier uncompressed callback', time: message.time };
  client.rows.set(legacy, { revision: 1, data: old });
  assert.deepEqual((await store.read(legacy)).data, old);
  await store.write(key, 2, c, undefined, legacy);
  assert.equal(await store.read(legacy), undefined);
});

test('inbox reads bound chunk count, reject incomplete data and tolerate concurrently adopted callbacks', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    key = 'case:20:100',
    inbox = key + ':rovo:1';
  const c = startCase(),
    message = { time: '2026-12-14', response: multilingualResponse() };
  await store.write(key, 0, c);
  await store.write(inbox, 0, message);
  const ref = client.rows.get(inbox).data.response,
    count = ref.count;
  const originalBatch = client.batchGet;
  let reads = 0;
  client.batchGet = async (keys) => {
    reads++;
    return originalBatch(keys);
  };
  ref.count = 80;
  await assert.rejects(store.read(inbox), /unavailable/);
  assert.equal(reads, 0);
  ref.count = count;
  const partKey = ref.prefix + ':0',
    part = client.rows.get(partKey);
  client.rows.delete(partKey);
  await assert.rejects(store.read(inbox), /unavailable/);
  client.rows.set(partKey, part);
  client.batchGet = async (keys) => {
    await store.write(key, 1, c, undefined, inbox);
    return originalBatch(keys);
  };
  assert.equal(await store.read(inbox), undefined);
});

test('a concurrent case change can win before adoption without losing or changing the waiting message', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    key = 'case:20:100',
    inbox = key + ':rovo:1';
  const c = startCase(),
    edited = structuredClone(c),
    drafted = structuredClone(c);
  edited.audit.push({ event: 'Officer edited the case', actor: 'office', time: 'now' });
  drafted.audit.push({ event: 'Rovo report prepared', actor: 'office', time: 'now' });
  const message = { time: '2026-12-14', response: multilingualResponse() };
  await store.write(key, 0, c);
  await store.write(inbox, 0, message);
  const [ordinary, adoption] = await Promise.allSettled([
    store.write(key, 1, edited),
    store.write(key, 1, drafted, undefined, inbox),
  ]);
  assert.equal(ordinary.status, 'fulfilled');
  assert.match(adoption.reason.message, /Another update/);
  assert.deepEqual((await store.read(inbox)).data, message);
  const head = await store.read(key);
  head.data.audit.push(drafted.audit.at(-1));
  await store.write(key, head.revision, head.data, undefined, inbox);
  assert.deepEqual((await store.read(key)).data.audit.slice(-2), [
    edited.audit.at(-1),
    drafted.audit.at(-1),
  ]);
  assert.equal(await store.read(inbox), undefined);
});

test('archived PDF downloads describe large files without reading their bytes and fetch bounded parts', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    key = 'case:20:100',
    fileKey = key + ':pdf:1',
    c = startCase();
  const bytes = 'QUJD'.repeat(965000);
  await store.write(key, 0, c, { key: fileKey, base64: bytes });
  const originalBatch = client.batchGet,
    batches = [];
  client.batchGet = async (keys) => {
    batches.push(keys.length);
    return originalBatch(keys);
  };
  const info = await store.fileInfo(fileKey);
  assert.equal(info.parts, 2);
  assert.match(info.digest, /^[0-9a-f]{64}$/);
  assert.equal(info.base64, undefined);
  assert.deepEqual(batches, []);
  const first = await store.filePart(fileKey, 0),
    second = await store.filePart(fileKey, 1);
  assert.deepEqual([first.part, second.part], [0, 1]);
  assert.equal(first.base64.length, 3600000);
  assert.equal(first.base64 + second.base64, bytes);
  assert.ok([first, second].every((part) => part.digest === info.digest && part.parts === 2));
  assert.ok(batches.every((n) => n <= 20));
  await assert.rejects(store.filePart(fileKey, 2), /available PDF part/);
  assert.equal(await store.fileInfo(key + ':pdf:missing'), undefined);
  const old = key + ':pdf:0';
  client.rows.set(old, 'QUJD');
  assert.equal((await store.fileInfo(old)).base64, 'QUJD');
  assert.equal((await store.filePart(old, 0)).parts, 1);
  const small = key + ':pdf:2',
    compact = 'QUJD'.repeat(70000);
  await store.write(key, 1, c, { key: small, base64: compact });
  assert.equal((await store.fileInfo(small)).base64, compact);
});

test('the Report download reads the filed version in bounded calls and scopes each part to its Jira case', async () => {
  const site = fixture(),
    issue = site.createIssue('Filed appraisal'),
    store = makeStore(memoryKvs());
  const key = 'case:20:' + issue.id,
    c = startCase(),
    bytes = 'QUJD'.repeat(965000);
  c.key = issue.key;
  c.status = 'Submitted';
  c.reports = [{ version: 1, submission: 1, editable: false, attachmentId: '' }];
  await store.write('config:20', 0, config);
  await store.write(key, 0, c, { key: key + ':pdf:1', base64: bytes });
  const ctx = { accountId: 'office', projectId: '20', issueId: issue.id };
  const svc = makeService(site.api('office'), store),
    calls = [];
  const file = await readReportFile(
    async (method, p) => {
      const result = await svc[method](ctx, p);
      assert.ok(Buffer.byteLength(JSON.stringify(result)) < 5000000);
      calls.push(result);
      return result;
    },
    issue.id,
    1,
  );
  assert.equal(file.name, issue.key + '-v1.pdf');
  assert.equal(file.base64, bytes);
  assert.deepEqual(
    calls.map((p) => p.part),
    [0, 1],
  );
  const second = { issueId: issue.id, version: 1, part: 1, digest: calls[0].digest };
  await assert.rejects(svc.reportFile(ctx, { ...second, digest: 'wrong' }), /changed/);
  await assert.rejects(
    makeService(site.api('other'), store).reportFile({ ...ctx, accountId: 'other' }, second),
    /assigned/,
  );
});
test('a failed atomic write cannot publish its report file or advance the revision', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    c = startCase();
  await store.write('case:20:100', 0, c);
  client.failNext();
  await assert.rejects(
    store.write('case:20:100', 1, c, { key: 'pdf:1', base64: 'sample' }),
    /failed/,
  );
  assert.equal(await store.file('pdf:1'), undefined);
  assert.equal((await store.read('case:20:100')).revision, 1);
});

test('large editable documents, pinned formats and multi-part PDFs round-trip with a small case head', async () => {
  const client = memoryKvs(),
    store = makeStore(client),
    c = startCase(),
    key = 'case:20:100';
  const doc = {
    type: 'doc',
    content: Array.from({ length: 3300 }, (_, i) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Editable inspection table row ' + i }],
    })),
  };
  c.reports = [{ version: 1, document: doc }];
  c.reportFormat = { pageId: '501', version: 3, document: doc };
  const file = 'ABC='.repeat(180000);
  await store.write(key, 0, c, { key: key + ':pdf:1', base64: file });
  assert.deepEqual((await store.read(key)).data.reports[0].document, doc);
  assert.deepEqual((await store.read(key)).data.reportFormat.document, doc);
  assert.equal(await store.file(key + ':pdf:1'), file);
  assert.ok(JSON.stringify(await store.summary(key)).length < 8000);
  assert.ok([...client.rows.values()].every((x) => Buffer.byteLength(JSON.stringify(x)) < 235000));
  c.reports[0].document = { type: 'doc', content: [{ type: 'paragraph' }] };
  await store.write(key, 1, c);
  assert.deepEqual((await store.read(key)).data.reports[0].document, c.reports[0].document);
  assert.equal(await store.file(key + ':pdf:1'), file);
});
