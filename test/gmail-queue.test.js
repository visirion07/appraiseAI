import assert from 'node:assert/strict';
import test from 'node:test';
import { makeGmailQueue } from '../src/gmail-queue.js';

const queue = { readyId: 'Label_1', processingId: 'Label_2', historyId: '1234' };
const connectedAt = '2026-12-16T08:45:37.418Z';
const input = { queue, accessToken: 'fixture-only', connectedAt };
const ready = [queue.readyId],
  done = [queue.readyId, queue.processingId];
const err = (status) => Object.assign(Error('Provider error'), { status });
const msg = (id, labelIds = ready, when = connectedAt, threadId = 't1') => ({
  id,
  threadId,
  labelIds: [...labelIds],
  internalDate: String(new Date(when).getTime()),
  subject: 'Request ' + id,
  body: 'Text ' + id,
  from: 'source@example.invalid',
  attachments: [],
});
function api(
  get,
  write = async () => {},
  readAttachment = async () => Buffer.from('sample'),
  options = {},
) {
  const names = options.names || { Label_1: 'ready-for-processing', Label_2: 'processing' };
  const calls = [];
  return {
    calls,
    provider: makeGmailQueue({
      now: options.now,
      get(token, url, limit) {
        assert.equal(token, 'fixture-only');
        const u = new URL(url);
        assert.equal(u.origin, 'https://gmail.googleapis.com');
        const req = { path: u.pathname.split('/users/me')[1], q: u.searchParams, limit };
        calls.push(req);
        if (req.path.startsWith('/labels/')) {
          const id = decodeURIComponent(req.path.slice('/labels/'.length));
          if (!(id in names)) throw err(404);
          return { id, name: names[id], type: 'user' };
        }
        return get(req);
      },
      write(token, url, method, body) {
        assert.equal(token, 'fixture-only');
        const req = { path: new URL(url).pathname.split('/users/me')[1], method, body };
        calls.push(req);
        return write(req);
      },
      parseMessage(raw) {
        return {
          id: raw.id,
          subject: raw.subject || '',
          from: raw.from || '',
          receivedAt: new Date(+raw.internalDate).toISOString(),
          body: raw.body || '',
          attachments: raw.attachments || [],
          bodyTruncated: false,
        };
      },
      readAttachment,
    }),
  };
}

test('activation reuses exact labels, creates only missing labels, and pins the initial profile checkpoint', async () => {
  const directory = [{ name: 'ready-for-processing', id: queue.readyId, type: 'user' }];
  const { provider, calls } = api(
    async (req) =>
      req.path === '/profile'
        ? { emailAddress: 'Bank@Example.com', historyId: '1234' }
        : { labels: directory },
    async (req) => {
      assert.equal(req.path, '/labels');
      assert.deepEqual(req.body, {
        name: 'processing',
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
      });
      const l = { ...req.body, id: queue.processingId, type: 'user' };
      directory.push(l);
      return l;
    },
  );
  assert.deepEqual(await provider.mailbox(input), {
    id: 'bank@example.com',
    address: 'bank@example.com',
    queue,
  });
  assert.deepEqual((await provider.mailbox(input)).queue, queue);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
});

test('two consents racing to create the exact Ready label can share it, and wrong casing is never substituted', async () => {
  let listed = 0;
  const exact = { name: 'ready-for-processing', id: 'r', type: 'user' };
  const { provider } = api(
    async (req) =>
      req.path === '/profile'
        ? { emailAddress: 'b@example.com', historyId: '1' }
        : { labels: [{ name: 'processing', id: 'p', type: 'user' }, ...(listed++ ? [exact] : [])] },
    async () => {
      throw err(409);
    },
  );
  assert.equal((await provider.mailbox(input)).queue.readyId, 'r');
  const other = api(
    async (req) =>
      req.path === '/profile'
        ? { emailAddress: 'b@example.com', historyId: '1' }
        : { labels: [{ name: 'Ready-For-Processing', id: 'wrong', type: 'user' }] },
    async () => {
      throw err(400);
    },
  );
  await assert.rejects(other.provider.mailbox(input), (e) => e.status === 400);
});

test('bootstrap admits only the preceding five UTC minutes and hands off to consent-time history for older newly tagged mail', async () => {
  const end = Date.parse(connectedAt),
    rows = new Map([
      ['recent', msg('recent', ready, end - 1, 'new-thread')],
      ['edge', msg('edge', ready, end - 300000, 'edge-thread')],
      ['old', msg('old', ready, end - 300001, 'old-thread')],
      ['future', msg('future', ready, end + 1, 'future-thread')],
      ['done', msg('done', done, end - 20, 'done-thread')],
    ]);
  const { provider, calls } = api(async ({ path, q }) => {
    if (path === '/messages') {
      assert.equal(q.get('labelIds'), queue.readyId);
      const from = Math.floor((end - 300000) / 1000) - 1,
        to = Math.floor(end / 1000) + 1;
      assert.equal(q.get('q'), 'after:' + from + ' before:' + to);
      return { messages: [...rows.values()].map(({ id, threadId }) => ({ id, threadId })) };
    }
    if (path === '/history') {
      assert.equal(q.get('startHistoryId'), '1234');
      assert.equal(q.get('labelId'), queue.readyId);
      return {
        historyId: '1300',
        history: [
          { labelsAdded: [{ message: { id: 'old', threadId: 'old-thread' }, labelIds: ready }] },
        ],
      };
    }
    assert.equal(q.get('fields'), 'id,threadId,labelIds,internalDate');
    return rows.get(path.split('/').at(-1));
  });
  const first = await provider.listReady(input);
  assert.deepEqual(first.ids, ['new-thread', 'edge-thread']);
  assert.equal(first.checkpoint, undefined);
  const next = await provider.listReady({ ...input, pageToken: first.nextPageToken });
  assert.deepEqual(next, { ids: ['old-thread'], nextPageToken: '', checkpoint: '1300' });
  assert.ok(!calls.some((c) => c.q?.get('format') === 'full'));
});

test('a bulk label change and subsequent Gmail history pages drain exactly once before the checkpoint advances', async () => {
  const ids = Array.from({ length: 27 }, (_, i) => 'thread-' + i);
  const { provider } = api(async ({ q }) => {
    assert.equal(q.get('startHistoryId'), '5');
    if (q.get('pageToken') === 'fromGoogle')
      return {
        historyId: '35',
        history: [
          {
            messagesAdded: [{ message: { threadId: 'delivered' } }],
            labelsRemoved: [{ message: { threadId: 'retry' }, labelIds: [queue.processingId] }],
          },
        ],
      };
    return {
      historyId: '34',
      nextPageToken: 'fromGoogle',
      history: [
        {
          labelsAdded: [
            ...ids.map((threadId) => ({ message: { threadId }, labelIds: ready })),
            { message: { threadId: 'ignore-other' }, labelIds: ['other'] },
          ],
        },
      ],
    };
  });
  let pageToken = '',
    checkpoint = '5';
  const seen = [];
  do {
    const page = await provider.listReady({ ...input, checkpoint, pageToken });
    seen.push(...page.ids);
    assert.ok(page.ids.length <= 10);
    pageToken = page.nextPageToken;
    if (pageToken) assert.equal(page.checkpoint, undefined);
    else checkpoint = page.checkpoint;
  } while (pageToken);
  assert.deepEqual(seen, [...ids, 'delivered', 'retry']);
  assert.equal(checkpoint, '35');
});

test('expired history scans only pending Ready, preserves a fresh checkpoint across pages, and recovers changes during rescan', async () => {
  const { provider, calls } = api(async ({ path, q }) => {
    if (path === '/history') {
      if (q.get('startHistoryId') === '10') throw err(404);
      assert.equal(q.get('startHistoryId'), '800');
      return {
        historyId: '920',
        history: [{ labelsAdded: [{ message: { threadId: 'during-recovery' }, labelIds: ready }] }],
      };
    }
    if (path === '/profile') return { historyId: '800' };
    if (path === '/messages') {
      assert.equal(q.get('labelIds'), queue.readyId);
      assert.equal(q.has('q'), false);
      return q.has('pageToken')
        ? { messages: [{ id: 'done', threadId: 't1' }] }
        : { messages: [{ id: 'old', threadId: 't1' }], nextPageToken: 'next' };
    }
    const id = path.split('/').at(-1);
    return msg(id, id === 'done' ? done : ready, 0);
  });
  const a = await provider.listReady({ ...input, checkpoint: '10' });
  const b = await provider.listReady({ ...input, pageToken: a.nextPageToken });
  const c = await provider.listReady({ ...input, pageToken: b.nextPageToken });
  assert.deepEqual(a.ids, ['t1']);
  assert.deepEqual(b.ids, []);
  assert.deepEqual(c.ids, ['during-recovery']);
  assert.equal(c.checkpoint, '920');
  assert.equal(calls.filter((x) => x.path === '/profile').length, 1);
});

test('thread metadata selects individual approved messages oldest-first without opening unstamped private replies or completed originals', async () => {
  const now = Date.parse(connectedAt);
  const rows = new Map([
    ['old', msg('old', ready, now - 100000)],
    ['new', msg('new', ready, now)],
    ['private', msg('private', [])],
    ['done', msg('done', done)],
    ['withdrawn', msg('withdrawn', ready)],
  ]);
  rows.get('old').attachments = [{ id: 'same', name: 'archive.pdf' }];
  rows.get('new').attachments = [{ id: 'same', name: 'recent.pdf' }];
  const { provider, calls } = api(async ({ path, q }) => {
    if (path.startsWith('/threads/')) return { id: 't1', messages: [...rows.values()].reverse() };
    const id = path.split('/').at(-1);
    const m = rows.get(id);
    if (id === 'withdrawn') return { ...m, labelIds: [] };
    return m;
  });
  const r = await provider.getReadyThread({ ...input, id: 't1' });
  assert.deepEqual(r.messageIds, ['old', 'new']);
  assert.deepEqual(
    r.messages.map((m) => m.body),
    ['Text old', 'Text new'],
  );
  assert.deepEqual(
    r.attachments.map((a) => a.sourceMessageId),
    ['old', 'new'],
  );
  assert.notEqual(r.attachments[0].id, r.attachments[1].id);
  assert.deepEqual(
    calls.filter((c) => c.q?.get('format') === 'full').map((c) => c.path),
    ['/messages/old', '/messages/new'],
  );
  assert.doesNotMatch(
    calls.find((r) => r.path === '/threads/t1').q.get('fields'),
    /subject|snippet|body|headers/i,
  );
});

test('six-message slices and exclusions expose a seventh tagged message before the worker creates a ticket', async () => {
  const rows = Array.from({ length: 7 }, (_, i) =>
    msg('m' + i, ready, Date.parse(connectedAt) + i),
  );
  rows[6].body = 'Property address: The Seventh Message';
  const { provider } = api(async ({ path }) =>
    path.startsWith('/threads/')
      ? { id: 't1', messages: rows }
      : rows.find((m) => path.endsWith('/' + m.id)),
  );
  const first = await provider.getReadyThread({ ...input, id: 't1' });
  assert.equal(first.more, true);
  assert.equal(first.messages.length, 6);
  const next = await provider.getReadyThread({
    ...input,
    id: 't1',
    excludeMessageIds: first.messageIds,
  });
  assert.equal(next.more, false);
  assert.deepEqual(next.messageIds, ['m6']);
  assert.match(next.body, /Seventh/);
});

test('an attachment download and its transfer back to the worker both need positive queue membership of the same native message', async () => {
  const m = msg('m1');
  m.attachments = [{ id: 'part:2', name: 'sample.jpg' }];
  let reads = 0,
    withdrawOnDownload = false;
  const { provider } = api(
    async ({ path }) => (path.startsWith('/threads/') ? { id: 't1', messages: [m] } : m),
    undefined,
    async ({ messageId, id }) => {
      assert.equal(messageId, 'm1');
      assert.equal(id, 'part:2');
      reads++;
      if (withdrawOnDownload) m.labelIds = [];
      return Buffer.from([32]);
    },
  );
  const thread = await provider.getReadyThread({ ...input, id: 't1' });
  const p = { ...input, messageId: 't1', id: thread.attachments[0].id };
  assert.deepEqual(await provider.getReadyAttachment(p), Buffer.from([32]));
  await assert.rejects(
    provider.getReadyAttachment({ ...p, messageId: 'other' }),
    (e) => e.status === 404,
  );
  withdrawOnDownload = true;
  await assert.rejects(provider.getReadyAttachment(p), (e) => e.status === 404);
  await assert.rejects(provider.getReadyAttachment(p), (e) => e.status === 404);
  assert.equal(reads, 2);
});

test('processing marks only the captured messages, keeps Ready, tolerates retry, and leaves a newly tagged reply discoverable', async () => {
  const rows = new Map([
    ['a', msg('a')],
    ['b', msg('b')],
    ['new', msg('new', [])],
    ['outside', msg('outside', ready, connectedAt, 'outside-thread')],
  ]);
  const writes = [];
  const { provider } = api(
    async ({ path }) =>
      path.startsWith('/threads/')
        ? { id: 't1', messages: [...rows.values()].filter((m) => m.threadId === 't1') }
        : rows.get(path.split('/').at(-1)),
    async (r) => {
      assert.equal(r.path, '/messages/batchModify');
      writes.push(r.body);
      for (const id of r.body.ids) rows.get(id).labelIds.push(...r.body.addLabelIds);
    },
  );
  const captured = await provider.getReadyThread({ ...input, id: 't1' });
  rows.get('b').labelIds = [];
  rows.get('new').labelIds = [queue.readyId];
  await provider.markProcessing({
    ...input,
    id: 't1',
    messageIds: [...captured.messageIds, 'outside'],
  });
  await provider.markProcessing({ ...input, id: 't1', messageIds: captured.messageIds });
  assert.deepEqual(writes, [{ ids: ['a'], addLabelIds: [queue.processingId] }]);
  assert.deepEqual(rows.get('a').labelIds, done);
  assert.deepEqual((await provider.getReadyThread({ ...input, id: 't1' })).messageIds, ['new']);
});

test('withdrawn or stamped labels on a full or fallback response erase the candidate without leaking contents', async () => {
  for (const fallback of [false, true]) {
    const m = msg('m'),
      { provider } = api(async ({ path, q }) => {
        if (path.startsWith('/threads/')) return { id: 't1', messages: [m] };
        if (q.get('format') === 'full' && fallback) throw err(413);
        if (q.get('fields') === 'id,threadId,labelIds,internalDate') return m;
        return { ...m, labelIds: done };
      });
    assert.deepEqual(await provider.getReadyThread({ ...input, id: 't1' }), {
      id: 't1',
      eligible: false,
    });
  }
});

test('authorization revocation between metadata and side effects stops Gmail reads and writes', async () => {
  const m = msg('m');
  const { provider, calls } = api(async ({ path }) =>
    path === '/profile'
      ? { emailAddress: 'bank@example.com', historyId: '1' }
      : path === '/labels'
        ? { labels: [] }
        : path.startsWith('/threads/')
          ? { id: 't1', messages: [m] }
          : m,
  );
  const assertActive = async () => {
    throw Object.assign(Error('Consent changed.'), { inactive: true });
  };
  await assert.rejects(provider.mailbox({ ...input, assertActive }), (e) => e.inactive);
  await assert.rejects(
    provider.getReadyThread({ ...input, id: 't1', assertActive }),
    (e) => e.inactive,
  );
  await assert.rejects(
    provider.markProcessing({ ...input, id: 't1', messageIds: ['m'], assertActive }),
    (e) => e.inactive,
  );
  assert.ok(!calls.some((c) => c.method === 'POST' || c.q?.get('format') === 'full'));
});

test('renaming or deleting either pinned label holds discovery and retry-only reads or writes without touching a message', async () => {
  for (const name of ['ready', 'processing']) {
    const names = { Label_1: 'ready-for-processing', Label_2: 'processing' };
    if (name === 'ready') names.Label_1 = 'Family';
    else delete names.Label_2;
    const { provider, calls } = api(
      async () => assert.fail('Read a message after a rename'),
      async () => assert.fail('Stamped a message after a rename'),
      undefined,
      { names },
    );
    for (const op of [
      () => provider.listReady({ ...input, checkpoint: '10' }),
      () => provider.getReadyThread({ ...input, id: 't1' }),
      () => provider.getReadyAttachment({ ...input, messageId: 't1', id: 'unused' }),
      () => provider.markProcessing({ ...input, id: 't1', messageIds: ['m1'] }),
    ])
      await assert.rejects(
        op,
        (e) => e.code === 'mail_tags_changed' && /restore|reconnect/i.test(e.message),
      );
    assert.ok(
      calls.every((c) => c.path.startsWith('/labels/') && c.q.get('fields') === 'id,name,type'),
    );
  }
});

test('label-name proof is shared within a poll, expires promptly, and cannot be reused after relabelling', async () => {
  let elapsed = 0;
  const names = { Label_1: 'ready-for-processing', Label_2: 'processing' };
  const { provider, calls } = api(async () => ({ id: 't1', messages: [] }), undefined, undefined, {
    names,
    now: () => elapsed,
  });
  await provider.getReadyThread({ ...input, id: 't1' });
  await provider.getReadyThread({ ...input, id: 't1' });
  assert.equal(calls.filter((c) => c.path.startsWith('/labels/')).length, 2);
  names.Label_1 = 'Family';
  elapsed += 30_001;
  await assert.rejects(
    provider.getReadyThread({ ...input, id: 't1' }),
    (e) => e.code === 'mail_tags_changed',
  );
  assert.equal(calls.filter((c) => c.path.startsWith('/threads/')).length, 2);
});
