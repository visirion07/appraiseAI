import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { makeMailAuth } from '../src/mail-auth.js';
import { makeMailControl } from '../src/mail-control.js';
import { makeMailDirectory } from '../src/mail-runtime.js';

const admin = { projectId: '11', accountId: 'admin' };
const params = { provider: 'google', workflow: 'office-tagged-threads', ownerId: 'office' };
function fixture(extra = {}) {
  const rows = new Map(),
    secure = new Map(),
    events = [];
  const store = {
    read: async (key) => structuredClone(rows.get(key)),
    write: async (key, revision, data) => {
      if ((rows.get(key)?.revision || 0) !== revision)
        throw Error('Another update arrived. Refresh before saving.');
      rows.set(key, { revision: revision + 1, data: structuredClone(data) });
    },
  };
  for (const id of ['11', '12', '13', '14', '15'])
    rows.set('config:' + id, { revision: 1, data: { offices: ['office'], workType: '1' } });
  const provider = {
    ready: () => true,
    authorizationUrl: ({ state }) => 'https://accounts.example/?state=' + state,
    exchange: async () => ({ accessToken: 'private', refreshToken: 'refresh', expiresIn: 3600 }),
    refresh: async () => ({ accessToken: 'renewed', expiresIn: 3600 }),
    mailbox: async () => ({
      id: 'demo@example.com',
      address: 'demo@example.com',
      queue: { readyId: 'Label_1', processingId: 'Label_2' },
    }),
    listReady: async (opts) => {
      events.push(['list', opts]);
      return { ids: [], nextPageToken: '' };
    },
  };
  const auth = makeMailAuth({
    store,
    provider,
    secrets: {
      getSecret: async (k) => secure.get(k),
      setSecret: async (k, v) => secure.set(k, v),
      deleteSecret: async (k) => secure.delete(k),
    },
    callbackUrl: 'https://app.example/mail',
    now: () => Date.parse('2026-12-16T10:00:00Z'),
  });
  const makeWorker = ({ enroll }) => ({
    poll: async (options) => {
      events.push(['poll', options]);
      await options.source.listReady({
        after: '2026-12-16T10:00:00Z',
        before: '2026-12-16T10:01:00Z',
      });
      await enroll({
        projectId: options.projectId,
        ownerId: options.ownerId,
        issueId: '101',
        intake: { source: 'Email' },
      });
      return { status: 'complete', processed: 1 };
    },
    confirmAbsent: async (params) => events.push(['confirmed', params]),
  });
  const control = makeMailControl({
    store,
    auth,
    provider,
    jira: {},
    makeWorker,
    adminWorkspace: async (ctx) => ({
      roles: { admin: ctx.accountId === 'admin' },
      config: rows.get('config:' + ctx.projectId)?.data,
    }),
    enroll: async (payload) => events.push(['enroll', payload]),
    directory: async (after, limit) =>
      [...rows.keys()]
        .filter((k) => k.startsWith('mail-auth:') && rows.get(k).data.active?.grant)
        .map((k) => k.split(':')[1])
        .sort()
        .filter((id) => id > after)
        .slice(0, limit),
    ...extra,
  });
  const start = async (projectId = '11') => {
    const out = await control.resolve('mailboxConnect', { ...admin, projectId }, params);
    return new URL(out.url).searchParams.get('state');
  };
  const finish = async (state) =>
    control.callback({ method: 'GET', queryParameters: { state: [state], code: ['ok'] } });
  return { store, rows, events, provider, control, auth, start, finish };
}
test('an obsolete mailbox form cannot start a broader approval flow', async () => {
  const f = fixture();
  await assert.rejects(
    f.control.resolve('mailboxConnect', admin, {
      provider: 'google',
      folder: 'INBOX',
      ownerId: 'office',
    }),
    /refresh mailbox/i,
  );
  assert.equal((await f.auth.status('11')).pending, false);
});
test('disconnect clears the held subjects only for the grant it removed', async () => {
  const f = fixture();
  await f.finish(await f.start());
  const route = await f.auth.connection('11');
  const key =
    'mail-connection:11:' +
    createHash('sha256')
      .update(JSON.stringify([route.connectionId]))
      .digest('hex');
  await f.store.write(key, 0, { held: [{ subject: 'Fictional original' }] });
  await f.control.resolve('mailboxDisconnect', admin);
  const { data } = await f.store.read(key);
  assert.deepEqual(data.held, []);
  assert.equal(data.heldClosed, true);
});
test('mailbox controls require a real project administrator and an explicitly registered office owner', async () => {
  const f = fixture();
  await assert.rejects(
    f.control.resolve(
      'mailboxStatus',
      { projectId: '11', accountId: 'field' },
      { roles: { admin: true } },
    ),
    /administrator/i,
  );
  await assert.rejects(
    f.control.resolve('mailboxConnect', admin, { ...params, ownerId: 'unknown' }),
    /office/i,
  );
  const state = await f.start();
  assert.ok((await f.control.resolve('mailboxStatus', admin, {})).pending);
  await assert.rejects(f.start(), /pending|cancel|disconnect/i);
  assert.equal((await f.finish(state)).outputKey, 'mail-connected');
  const status = await f.control.resolve('mailboxStatus', admin, { projectId: '12' });
  assert.equal(status.ownerId, 'office');
  assert.equal(status.connected, true);
  assert.ok(!JSON.stringify(status).includes('private'));
  await assert.rejects(f.start(), /disconnect/i);
});
test('public callback consumes bound consent and checks the roster again before enabling the scheduler', async () => {
  const f = fixture(),
    state = await f.start();
  f.rows.set('config:11', { revision: 2, data: { offices: [] } });
  assert.equal((await f.finish(state)).outputKey, 'mail-failed');
  assert.equal((await f.auth.status('11')).connected, false);
  assert.equal(
    (
      await f.control.callback({
        method: 'POST',
        queryParameters: { state: [state], code: ['fake'] },
      })
    ).outputKey,
    'mail-failed',
  );
  assert.equal(
    (
      await f.control.callback({
        method: 'GET',
        queryParameters: { state: ['fake', 'other'], code: ['x'] },
      })
    ).outputKey,
    'mail-failed',
  );
});
test('one firm mailbox survives a roster change and manual and scheduled polls route without an employee owner', async () => {
  for (const migrate of [false, true]) {
    const f = fixture();
    const officeConfig = {
      workType: '1',
      offices: ['new-desk'],
      locations: [{ id: 'west' }, { id: 'east' }],
    };
    if (migrate) await f.finish(await f.start());
    await f.store.write('config:11', 1, officeConfig);
    if (!migrate) {
      const result = await f.control.resolve('mailboxConnect', admin, {
        provider: 'google',
        workflow: params.workflow,
      });
      assert.equal(
        (await f.finish(new URL(result.url).searchParams.get('state'))).outputKey,
        'mail-connected',
      );
      assert.equal((await f.auth.connection('11')).ownerId, '');
    }
    await f.control.resolve('mailboxPoll', admin);
    assert.deepEqual(await f.control.scheduled(), { projects: 1, failures: 0 });
    const polls = f.events.filter(([event]) => event === 'poll').map(([, opts]) => opts);
    assert.equal(polls.length, 2);
    assert.deepEqual(
      polls.map((p) => p.ownerId),
      [null, null],
    );
    assert.equal(polls[0].connectionId, polls[1].connectionId);
    await assert.rejects(f.start(), /disconnect/i);
  }
});
test('manual and scheduled intake use the same bounded secured worker and never impersonate its office owner', async () => {
  const f = fixture();
  await f.finish(await f.start());
  const result = await f.control.resolve('mailboxPoll', admin, {
    projectId: '15',
    ownerId: 'other',
    folder: 'INBOX',
  });
  assert.equal(result.lastRun.status, 'complete');
  assert.equal(result.lastRun.processed, 1);
  const opts = f.events.find(([event]) => event === 'poll')[1];
  assert.equal(opts.ownerId, 'office');
  assert.equal(opts.projectId, '11');
  assert.equal(opts.folder, 'ready-for-processing');
  assert.ok(opts.maxMessages > 1);
  assert.ok(opts.maxFiles > 1);
  assert.ok(!('accessToken' in opts));
  const enroll = f.events.find(([event]) => event === 'enroll')[1];
  assert.equal(typeof enroll.isActive, 'function');
  assert.ok(!('accountId' in enroll));
  assert.ok(await enroll.isActive());
  assert.equal(f.events.find(([event]) => event === 'list')[1].accessToken, 'private');
  await f.control.scheduled();
  assert.equal(f.events.filter(([event]) => event === 'poll').length, 2);
  await f.control.resolve('mailboxDisconnect', admin, {});
  assert.equal(await enroll.isActive(), false);
  await f.control.scheduled();
  assert.equal(f.events.filter(([event]) => event === 'poll').length, 2);
});
test('fair batches continue past the first three projects and a changed office roster prevents mailbox reads', async () => {
  const f = fixture();
  for (const id of ['11', '12', '13', '14', '15']) await f.finish(await f.start(id));
  f.rows.set('config:12', { revision: 2, data: { offices: [] } });
  await f.control.scheduled();
  await f.control.scheduled();
  const ids = f.events.filter(([k]) => k === 'poll').map(([, o]) => o.projectId);
  assert.deepEqual(ids.sort(), ['11', '13', '14', '15']);
  assert.equal(
    (await f.control.resolve('mailboxStatus', { ...admin, projectId: '12' }, {})).lastRun.status,
    'ownerRequired',
  );
});
test('provider failures expose only the operation outcome; reconciliation requires explicit administrator confirmation', async () => {
  const f = fixture();
  await f.finish(await f.start());
  f.provider.listReady = async () => {
    throw Object.assign(Error('private message subject'), { status: 503 });
  };
  const status = await f.control.resolve('mailboxPoll', admin, {});
  assert.equal(status.lastRun.status, 'error');
  assert.ok(!JSON.stringify(status).includes('private message subject'));
  f.provider.listReady = async () => {
    throw Object.assign(Error('private label name'), { code: 'mail_tags_changed' });
  };
  const changed = await f.control.resolve('mailboxPoll', admin);
  assert.match(changed.lastRun.message, /Restore ready-for-processing and processing/);
  assert.ok(!JSON.stringify(changed).includes('private label name'));
  await assert.rejects(
    f.control.resolve('mailboxConfirmAbsent', admin, { confirmed: false }),
    /confirm/i,
  );
});

test('the scheduler continues when one project has an operational failure and counts that unsuccessful poll', async () => {
  const f = fixture();
  await f.finish(await f.start('11'));
  await f.finish(await f.start('12'));
  let attempted = 0;
  f.provider.listReady = async () => {
    if (++attempted === 1)
      throw Object.assign(new Error('sensitive error description'), { status: 429 });
    return { ids: [], nextPageToken: '' };
  };
  assert.deepEqual(await f.control.scheduled(), { projects: 2, failures: 1 });
  assert.equal(f.events.filter(([name]) => name === 'enroll').length, 1);
  const outcomes = await Promise.all(
    ['11', '12'].map((id) => f.control.resolve('mailboxStatus', { ...admin, projectId: id }, {})),
  );
  assert.ok(outcomes.some((o) => o.lastRun.message.includes('rate limit')));
  assert.ok(!JSON.stringify(outcomes).includes('sensitive error description'));
});

test('a queue read failure identifies the step without storing or logging mailbox data', async (t) => {
  const log = t.mock.method(console, 'warn', () => {});
  const f = fixture();
  await f.finish(await f.start());
  f.provider.listReady = async () => {
    throw Object.assign(Error('private subject or token'), {
      mailReason: 'empty_json',
      status: 200,
    });
  };
  await f.control.scheduled();
  const { lastRun } = await f.control.resolve('mailboxStatus', admin);
  assert.equal(lastRun.status, 'error');
  assert.match(lastRun.message, /listing tagged conversations/i);
  assert.match(lastRun.message, /empty response/i);
  assert.doesNotMatch(JSON.stringify(lastRun), /private|demo@example/);
  assert.equal(log.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /private|demo@example/);
});

test('the Forge directory commits the active index and grant reference together and pages by project identity', async () => {
  const rows = new Map(),
    filters = [];
  const client = {
    entity: (name) => {
      assert.equal(name, 'mailbox-project');
      return {
        get: async (key) => rows.get(key),
        query: () => ({
          index: (index, opts) => {
            assert.equal(index, 'by-connection');
            assert.deepEqual(opts.partition, ['active']);
            const page = {
              sort: (order) => {
                assert.equal(order, 'ASC');
                return page;
              },
              where: (condition) => {
                filters.push(condition);
                return page;
              },
              limit: () => page,
              getMany: async () => ({
                results: [...rows]
                  .filter(([, row]) => row.state === 'active')
                  .map(([key, value]) => ({ key, value })),
              }),
            };
            return page;
          },
        }),
      };
    },
    transact: () => ({
      set: (id, row, opts) => {
        assert.equal(opts.entityName, 'mailbox-project');
        assert.ok(opts.conditions);
        return {
          execute: async () => {
            if ((rows.get(id)?.revision || 0) !== row.revision - 1)
              throw Error('conditional error');
            rows.set(id, row);
          },
        };
      },
    }),
  };
  const directory = makeMailDirectory(client);
  await directory.write('mail-auth:42', 0, { pending: { id: 'pending' }, active: null });
  assert.deepEqual(await directory.list('', 3), []);
  await directory.write('mail-auth:42', 1, { active: { grant: 'vault-key' } });
  assert.deepEqual(await directory.list('41', 3), ['42']);
  assert.equal(filters.length, 1);
  await assert.rejects(directory.write('mail-auth:42', 1, { active: null }), /Another update/);
  assert.equal((await directory.read('mail-auth:42')).data.active.grant, 'vault-key');
  await directory.write('mail-auth:42', 2, { active: null });
  assert.deepEqual(await directory.list('', 3), []);
});
