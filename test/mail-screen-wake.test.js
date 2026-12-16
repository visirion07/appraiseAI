import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMailScreenWake } from '../src/mail-screen-wake.js';

const cloudId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const hook = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const url = 'https://api-private.atlassian.com/automation/webhooks/jira/a/' + cloudId + '/' + hook;
const token = 'fictional-webhook-token-for-a-test';
const parameters = {
  projectId: '20',
  connectionId: 'generation-a',
  marker: 'appraise-mail-' + 'c'.repeat(64),
  isActive: async () => true,
};
function fixture() {
  let time = Date.parse('2026-12-16T08:00:00Z');
  const settings = new Map(),
    records = new Map(),
    calls = [];
  const secrets = {
    getSecret: async (key) => structuredClone(settings.get(key)),
    setSecret: async (key, value) => {
      settings.set(key, structuredClone(value));
    },
  };
  const store = {
    read: async (key) => structuredClone(records.get(key)),
    async write(key, version, data) {
      if ((records.get(key)?.revision || 0) !== version)
        throw Error('Another update arrived. Refresh before saving.');
      records.set(key, { revision: version + 1, data: structuredClone(data) });
    },
  };
  let send = async () => ({ ok: true });
  const wake = makeMailScreenWake({
    store,
    secrets,
    now: () => time,
    fetch: async (...args) => {
      calls.push(args);
      return send(...args);
    },
  });
  return {
    wake,
    settings,
    records,
    calls,
    store,
    forward: (ms) => {
      time += ms;
    },
    respond: (handler) => {
      send = handler;
    },
  };
}

test('project webhook settings only persist the trusted tenant’s exact Atlassian Automation URL in secret storage', async () => {
  const f = fixture();
  assert.equal(await f.wake.configured('20'), false);
  for (const invalid of [
    url.replace(cloudId, hook),
    url.replace('https:', 'http:'),
    url.replace('api-private.atlassian.com', 'example.org'),
    url.replace('api-private', 'user@api-private'),
    url + '?query=private',
    url + '#test',
    url + '/',
    url + '\n',
  ]) {
    await assert.rejects(f.wake.configure('20', { url: invalid, token, cloudId }), /webhook URL/i);
  }
  for (const invalid of ['', ' ', 'a\nb', 'x'.repeat(5000)]) {
    await assert.rejects(
      f.wake.configure('20', { url, token: invalid, cloudId }),
      /webhook token/i,
    );
  }
  await assert.rejects(f.wake.configure('20', { url, token }), /webhook URL/i);
  assert.equal(f.settings.size, 0);
  assert.equal(await f.wake.configure('20', { url, token, cloudId }), true);
  assert.equal(await f.wake.configured('20'), true);
  assert.equal(await f.wake.configured('21'), false);
  assert.equal(f.records.size, 0);
  assert.equal(f.calls.length, 0);
});

test('one concurrent wake per delivery posts only an empty object and retries a still-pending generation after five minutes', async () => {
  const f = fixture();
  assert.deepEqual(await f.wake.notify(parameters), { status: 'unconfigured' });
  await f.wake.configure('20', { url, token, cloudId });
  const mixed = { ...parameters, subject: 'Private instructions', body: 'Private address' };
  const results = await Promise.all([f.wake.notify(mixed), f.wake.notify(mixed)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['sent', 'throttled']);
  assert.deepEqual(f.calls, [
    [
      url,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Automation-Webhook-Token': token,
        },
        body: '{}',
      },
    ],
  ]);
  assert.doesNotMatch(
    JSON.stringify([...f.records]),
    /fictional-webhook|api-private|Private|generation-a/,
  );
  f.forward(299999);
  assert.deepEqual(await f.wake.notify(mixed), { status: 'throttled' });
  f.forward(1);
  assert.deepEqual(await f.wake.notify(mixed), { status: 'sent' });
  assert.deepEqual(await f.wake.notify({ ...mixed, connectionId: 'replacement' }), {
    status: 'sent',
  });
});

test('a revoked or expired connection never wakes Automation, including revocation after claiming the retry slot', async () => {
  const f = fixture();
  await f.wake.configure('20', { url, token, cloudId });
  assert.deepEqual(await f.wake.notify({ ...parameters, isActive: async () => false }), {
    status: 'inactive',
  });
  assert.equal(f.records.size, 0);
  let active = true;
  const write = f.store.write;
  f.store.write = async (...args) => {
    await write(...args);
    active = false;
  };
  assert.deepEqual(await f.wake.notify({ ...parameters, isActive: async () => active }), {
    status: 'inactive',
  });
  assert.equal(f.calls.length, 0);
});

test('a rejected, redirected or failed wake exposes no credential and retries without an immediate second POST', async () => {
  const f = fixture();
  await f.wake.configure('20', { url, token, cloudId });
  for (const handler of [
    async () => ({ ok: false, status: 403 }),
    async () => ({ ok: true, redirected: true }),
    async () => {
      throw Error(url + '?unexpected=' + token);
    },
  ]) {
    f.respond(handler);
    assert.deepEqual(await f.wake.notify(parameters), { status: 'unavailable' });
    assert.deepEqual(await f.wake.notify(parameters), { status: 'throttled' });
    f.forward(300000);
  }
  f.respond(async () => ({ ok: true }));
  assert.deepEqual(await f.wake.notify(parameters), { status: 'sent' });
});
