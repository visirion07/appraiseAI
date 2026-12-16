import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMailAuth } from '../src/mail-auth.js';
import { READY_LABEL, TAGGED_WORKFLOW } from '../src/mail-tags.js';

const callbackUrl = 'https://installed.example/oauth/complete';
function fixture() {
  let clock = new Date('2026-12-16T09:00:00Z').getTime();
  const state = new Map(),
    vault = new Map(),
    calls = [];
  const store = {
    read: async (key) => structuredClone(state.get(key)),
    write: async (key, revision, data) => {
      if ((state.get(key)?.revision || 0) !== revision)
        throw Error('Another update arrived. Refresh before saving.');
      state.set(key, { data: structuredClone(data), revision: revision + 1 });
    },
  };
  const secrets = {
    getSecret: async (key) => structuredClone(vault.get(key)),
    setSecret: async (key, value) => vault.set(key, structuredClone(value)),
    deleteSecret: async (key) => vault.delete(key),
  };
  const provider = {
    ready: () => true,
    authorizationUrl: (p) => {
      calls.push(['authorize', p]);
      const url = new URL('https://accounts.example/consent');
      url.searchParams.set('state', p.state);
      return url.href;
    },
    exchange: async (p) => {
      calls.push(['exchange', p]);
      return { accessToken: 'private-at', refreshToken: 'private-rt', expiresIn: 3600 };
    },
    mailbox: async () => ({
      id: 'real-mailbox',
      address: 'demo@example.com',
      queue: { readyId: 'Label_1', processingId: 'Label_2', historyId: '230' },
    }),
    refresh: async (p) => {
      calls.push(['refresh', p]);
      return { accessToken: 'next-private-at', refreshToken: 'next-private-rt', expiresIn: 3600 };
    },
  };
  const auth = makeMailAuth({
    provider,
    store,
    secrets,
    callbackUrl: async () => callbackUrl,
    now: () => clock,
  });
  const start = async (project = '42') => {
    const result = await auth.start(project, {
      provider: 'google',
      redirectUri: 'https://wrong.example/trick',
    });
    return new URL(result.url).searchParams.get('state');
  };
  const connect = async () => auth.finish({ state: await start(), code: 'private-code' });
  return {
    auth,
    provider,
    store,
    secrets,
    calls,
    state,
    vault,
    start,
    connect,
    advance: (ms) => (clock += ms),
  };
}

test('consent is one use, bound to its original project and fixed redirect; tokens and proof never enter ordinary storage', async () => {
  const f = fixture();
  const state = await f.start();
  const request = f.calls[0][1];
  assert.equal(request.redirectUri, callbackUrl);
  const altered = state.slice(0, -2) + 'ZZ';
  await assert.rejects(
    f.auth.finish({ state: altered, code: 'private-code' }),
    /expired|invalid|used/i,
  );
  await f.auth.finish({
    state,
    projectId: '91',
    redirectUri: 'https://wrong.example/override',
    code: 'private-code',
  });
  await assert.rejects(f.auth.finish({ state, code: 'private-code' }), /expired|invalid|used/i);
  const status = await f.auth.status('42');
  assert.ok(status.connected);
  assert.equal(status.mailboxAddress, 'demo@example.com');
  assert.equal(status.folder, READY_LABEL);
  assert.equal(status.queue, undefined);
  assert.equal((await f.auth.access('42')).queue.historyId, '230');
  assert.equal((await f.auth.status('91')).connected, false);
  assert.equal((await f.auth.access('42')).accessToken, 'private-at');
  assert.equal(f.calls.filter(([name]) => name === 'exchange').length, 1);
  assert.equal(f.calls.find(([name]) => name === 'exchange')[1].verifier, request.verifier);
  const ordinary = JSON.stringify([...f.state.values()]) + JSON.stringify(status);
  for (const value of ['private-code', 'private-at', 'private-rt', request.verifier, state])
    assert.ok(!ordinary.includes(value), value);
});

test('a new consent or disconnect invalidates outstanding callbacks, and expiry precedes exchange', async () => {
  const f = fixture();
  const first = await f.start(),
    second = await f.start();
  await assert.rejects(f.auth.finish({ state: first, code: 'a' }), /expired|invalid|used/i);
  await f.auth.disconnect('42');
  await assert.rejects(f.auth.finish({ state: second, code: 'b' }), /expired|invalid|used/i);
  const expired = await f.start();
  f.advance(11 * 60_000);
  await assert.rejects(f.auth.finish({ state: expired, code: 'c' }), /expired/i);
  assert.ok(!f.calls.some(([k]) => k === 'exchange'));
});

test('overlapping OAuth callbacks exchange the authorization code once', async () => {
  const f = fixture(),
    state = await f.start();
  const results = await Promise.allSettled([
    f.auth.finish({ state, code: 'x' }),
    f.auth.finish({ state, code: 'x' }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(f.calls.filter(([k]) => k === 'exchange').length, 1);
});

test('disconnect racing a callback keeps intake off and removes an unpublished grant', async () => {
  const f = fixture();
  let release, entered;
  const blocked = new Promise((r) => (release = r)),
    inExchange = new Promise((r) => (entered = r));
  const exchange = f.provider.exchange;
  f.provider.exchange = async (p) => {
    entered();
    await blocked;
    return exchange(p);
  };
  const result = f.auth.finish({ state: await f.start(), code: 'x' });
  await inExchange;
  await f.auth.disconnect('42');
  release();
  await assert.rejects(result, /expired|invalid|used|changed/i);
  assert.equal(await f.auth.access('42'), null);
  assert.equal(f.vault.size, 0);
});

test('refresh rotates the secret, a revoked grant disconnects, and status contains no token', async () => {
  const f = fixture();
  await f.connect();
  f.advance(3600_000);
  const current = await f.auth.access('42');
  assert.equal(current.accessToken, 'next-private-at');
  assert.equal(f.calls.filter(([k]) => k === 'refresh')[0][1].refreshToken, 'private-rt');
  assert.equal(f.vault.size, 1);
  assert.ok(!JSON.stringify([...f.vault.values()]).includes('"private-rt"'));
  f.advance(3600_000);
  f.provider.refresh = async ({ refreshToken }) => {
    assert.equal(refreshToken, 'next-private-rt');
    throw Object.assign(Error('Expired grant'), { code: 'invalid_grant' });
  };
  assert.equal(await f.auth.access('42'), null);
  const status = await f.auth.status('42');
  assert.equal(status.connected, false);
  assert.equal(status.needsReconnect, true);
  assert.ok(!JSON.stringify(status).includes('private'));
  assert.equal(f.vault.size, 0);
});

test('revocation during refresh cannot resurrect credentials or return the new token to a poller', async () => {
  const f = fixture();
  await f.connect();
  f.advance(3600_000);
  let release, entered;
  const started = new Promise((r) => (entered = r)),
    unblock = new Promise((r) => (release = r));
  f.provider.refresh = async () => {
    entered();
    await unblock;
    return { accessToken: 'discard', refreshToken: 'discard', expiresIn: 3600 };
  };
  const refreshing = f.auth.access('42');
  await started;
  await f.auth.disconnect('42');
  release();
  assert.equal(await refreshing, null);
  assert.equal(f.vault.size, 0);
});

test('declining a replacement preserves the working connection and forces a fresh admin request', async () => {
  const f = fixture();
  await f.connect();
  const prior = await f.auth.access('42');
  const state = await f.start();
  await assert.rejects(f.auth.finish({ state, error: 'access_denied' }), /declined|incomplete/);
  assert.equal((await f.auth.access('42')).connectionId, prior.connectionId);
  await assert.rejects(f.auth.finish({ state, code: 'late' }), /expired|used/);
  assert.equal(f.vault.size, 1);
});

test('a temporary outage releases the refresh lease and a provider that omits rotation retains the previous refresh grant', async () => {
  const f = fixture();
  await f.connect();
  f.advance(3600_000);
  f.provider.refresh = async () => {
    throw Object.assign(new Error('Temporary outage'), { status: 503 });
  };
  await assert.rejects(f.auth.access('42'), /Temporary outage/);
  assert.equal((await f.auth.status('42')).connected, true);
  f.provider.refresh = async ({ refreshToken }) => {
    assert.equal(refreshToken, 'private-rt');
    return { accessToken: 'replacement', refreshToken: '', expiresIn: 3600 };
  };
  await f.auth.access('42');
  assert.equal((await f.auth.access('42', { forceRefresh: true })).accessToken, 'replacement');
});

test('old read-only grants and pending callbacks cannot process or stamp mail after the workflow changes', async () => {
  const f = fixture();
  await f.connect();
  const key = 'mail-auth:42';
  const prior = f.state.get(key);
  delete prior.data.active.workflow;
  delete prior.data.active.queue;
  const obsoleteGrant = prior.data.active.grant;
  assert.equal((await f.auth.status('42')).needsReconnect, true);
  assert.equal((await f.auth.status('42')).connected, false);
  assert.equal(await f.auth.access('42'), null);
  assert.equal(await f.auth.isActive('42', prior.data.active.connectionId), false);
  const state = await f.start();
  delete f.state.get(key).data.pending.workflow;
  await assert.rejects(f.auth.finish({ state, code: 'old-code' }), /expired|changed/);
  await f.connect();
  assert.equal(f.state.get(key).data.active.workflow, TAGGED_WORKFLOW);
  assert.equal(f.vault.has(obsoleteGrant), false);
});
