import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore } from '../src/store.js';
import { startCase, form } from './fixtures.js';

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
        set(key, value) {
          writes.push([key, value]);
          return this;
        },
        async execute() {
          if (fail) {
            fail = false;
            throw Error('transaction failed');
          }
          for (const [k, v] of writes) rows.set(k, structuredClone(v));
        },
      };
    },
  };
}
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
