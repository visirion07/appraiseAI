import assert from 'node:assert/strict';
import test from 'node:test';
import { makeOutlookQueue } from '../src/outlook-queue.js';
import { makeMailProvider } from '../src/mail-provider.js';
import { READY_LABEL, PROCESSING_LABEL } from '../src/mail-tags.js';

const start = '2026-12-16T05:00:00.000Z',
  end = '2026-12-16T05:05:00.000Z';
const inside = '2026-12-16T05:01:00.0000000Z',
  old = '2020-03-02T00:00:00Z';
const access = { accessToken: 'local-only', mailboxId: 'me-id' };
const message = (id, thread, when = inside, categories = [READY_LABEL]) => ({
  id,
  conversationId: thread,
  categories,
  lastModifiedDateTime: when,
  receivedDateTime: old,
  subject: 'Valuation',
  from: { emailAddress: { address: 'example@example.invalid' } },
  uniqueBody: { contentType: 'text', content: 'Please value unit ' + id },
  '@odata.etag': 'W/"v1"',
});
function env(rows) {
  const calls = [],
    files = new Map();
  function page(records, url, max) {
    const skip = Number(url.searchParams.get('$skip')) || 0;
    const size = Math.min(max, Number(url.searchParams.get('$top')) || max);
    const next = new URL(url);
    next.searchParams.set('$skip', String(skip + size));
    return {
      value: structuredClone(records.slice(skip, skip + size)),
      ...(url.searchParams.get('$count') === 'true' && { '@odata.count': records.length }),
      ...(skip + size < records.length && { '@odata.nextLink': next.href }),
    };
  }
  const fixture = {
    calls,
    files,
    rows,
    graphPageSize: 100,
    conflict: null,
    async get(token, href, limit, bytes) {
      assert.equal(token, access.accessToken);
      const url = new URL(href);
      calls.push({ method: 'GET', url });
      const path = url.pathname.split('/').slice(3).map(decodeURIComponent);
      if (!path.length) return { id: 'me-id', mail: 'office@example.invalid' };
      assert.equal(path[0], 'messages');
      if (path.length === 1) {
        const filter = url.searchParams.get('$filter');
        assert.match(filter, /categories\/any\(/);
        let found = rows.filter((r) => r.categories.includes(READY_LABEL));
        const conv = /conversationId eq '([^']+)'/.exec(filter)?.[1];
        if (conv) {
          found = found.filter((r) => r.conversationId === conv);
          if (/not\(?\s*categories\/any/.test(filter))
            found = found.filter((r) => !r.categories.includes(PROCESSING_LABEL));
          found.sort((a, b) => Date.parse(a.receivedDateTime) - Date.parse(b.receivedDateTime));
        } else {
          for (const [, op, value] of filter.matchAll(
            /lastModifiedDateTime (eq|ge|gt|lt) ([\d\-T:.]+Z)/g,
          )) {
            const complete = (date) =>
              date.replace(/(?:\.(\d+))?Z$/, (_, frac = '') => '.' + frac.padEnd(7, '0') + 'Z');
            const t = complete(value);
            found = found.filter((row) => {
              const d = complete(row.lastModifiedDateTime);
              return op === 'eq' ? d === t : op === 'ge' ? d >= t : op === 'gt' ? d > t : d < t;
            });
          }
          found.sort((a, b) => a.lastModifiedDateTime.localeCompare(b.lastModifiedDateTime));
        }
        return page(found, url, fixture.graphPageSize);
      }
      const row = rows.find((r) => r.id === path[1]);
      if (!row) throw Object.assign(Error('Missing.'), { status: 404 });
      if (path.length === 2) return structuredClone(row);
      assert.equal(path[2], 'attachments');
      if (path.length === 3) return page(files.get(row.id) || [], url, fixture.graphPageSize);
      assert.equal(path[4], '$value');
      assert.equal(bytes, true);
      assert.ok(limit <= 10 * 1024 * 1024);
      return Buffer.from(row.id + ':' + path[3]);
    },
    async write(token, href, method, payload, headers) {
      const url = new URL(href),
        row = rows.find((r) => r.id === decodeURIComponent(url.pathname.split('/').at(-1)));
      assert.equal(token, access.accessToken);
      assert.equal(method, 'PATCH');
      calls.push({ method, url, headers, payload });
      if (fixture.conflict) {
        const change = fixture.conflict;
        fixture.conflict = null;
        change(row);
      }
      if (headers['If-Match'] !== row['@odata.etag'])
        throw Object.assign(Error('Conflict'), { status: 412 });
      assert.deepEqual(Object.keys(payload), ['categories']);
      row.categories = [...payload.categories];
      row['@odata.etag'] = 'W/"v3"';
      row.lastModifiedDateTime = '2026-12-16T05:06:00Z';
      return structuredClone(row);
    },
  };
  fixture.queue = makeOutlookQueue(fixture);
  return fixture;
}
test('category discovery selects only metadata and uses category modification time for a years-old conversation', async () => {
  const f = env([
    message('new', 'target'),
    message('old', 'outside', old),
    message('other', 'unapproved', inside, []),
    message('done', 'stamped', inside, [READY_LABEL, PROCESSING_LABEL]),
  ]);
  const answers = await f.queue.listReady({ ...access, after: start, before: end });
  assert.deepEqual(answers.ids, ['target']);
  assert.equal(answers.nextPageToken, '');
  assert.equal(Date.parse(answers.checkpoint), Date.parse(end));
  assert.ok(f.calls.every((c) => !/(body|subject|from)/i.test(c.url.searchParams.get('$select'))));
  assert.deepEqual(await f.queue.mailbox(access), {
    id: 'me-id',
    address: 'office@example.invalid',
    queue: { readyId: READY_LABEL, processingId: PROCESSING_LABEL },
  });
});

test('a held conversation at a shared modification time cannot starve later conversations or slide past a changing page', async () => {
  const rows = Array.from({ length: 26 }, (_, i) => message('m' + i, 't' + i, inside));
  rows.push(message('later', 'last', '2026-12-16T05:02:00.0000000Z'));
  const f = env(rows);
  f.graphPageSize = 4;
  let pageToken = '',
    guard = 0;
  const seen = new Set();
  do {
    const r = await f.queue.listReady({ ...access, after: start, before: end, pageToken });
    if (r.nextPageToken) assert.notEqual(r.nextPageToken, pageToken);
    for (const id of r.ids) {
      seen.add(id);
      if (!['t2', 't7'].includes(id))
        await f.queue.markProcessing({
          ...access,
          id,
          messageIds: [rows.find((x) => x.conversationId === id).id],
        });
    }
    pageToken = r.nextPageToken;
    assert.ok(++guard < 80);
  } while (pageToken);
  assert.equal(seen.size, 27);
  assert.ok(seen.has('last'));
});

test('a conversation snapshot only exposes approved messages, exact originals and a separately tagged later reply', async () => {
  const rows = [
    message('m1', 'c'),
    message('m2', 'c'),
    message('m3', 'c', inside, []),
    message('m4', 'c', inside, [PROCESSING_LABEL, READY_LABEL]),
    message('x', 'another'),
  ];
  const f = env(rows);
  for (const m of ['m1', 'm2'])
    f.files.set(m, [
      {
        id: 'same-id',
        name: 'deed.pdf',
        size: 10,
        contentType: 'application/pdf',
        '@odata.type': '#microsoft.graph.fileAttachment',
      },
    ]);
  const snap = await f.queue.getReadyThread({ ...access, id: 'c' });
  assert.equal(snap.eligible, true);
  assert.deepEqual(snap.messageIds, ['m1', 'm2']);
  assert.deepEqual(
    snap.messages.map((m) => m.id),
    snap.messageIds,
  );
  assert.deepEqual(
    snap.attachments.map((a) => a.sourceMessageId),
    snap.messageIds,
  );
  assert.notEqual(snap.attachments[0].id, snap.attachments[1].id);
  for (const file of snap.attachments)
    assert.equal(
      (await f.queue.getReadyAttachment({ ...access, messageId: 'c', id: file.id })).toString(),
      file.sourceMessageId + ':same-id',
    );
  await assert.rejects(
    f.queue.getReadyAttachment({ ...access, messageId: 'another', id: snap.attachments[0].id }),
  );
  await f.queue.markProcessing({ ...access, id: 'c', messageIds: snap.messageIds });
  rows[2].categories.push(READY_LABEL);
  assert.deepEqual((await f.queue.getReadyThread({ ...access, id: 'c' })).messageIds, ['m3']);
  assert.ok(!f.calls.some((c) => /\/m4(?:\/|$)/.test(c.url.pathname)));
});

test('Outlook merges freshly read categories on 412, respects withdrawal and retries an already marked message', async () => {
  const f = env([message('one', 'thread', inside, [READY_LABEL, 'Blue'])]);
  f.conflict = (row) => {
    row.categories.push('Legal');
    row['@odata.etag'] = 'W/"v2"';
  };
  await f.queue.markProcessing({ ...access, id: 'thread', messageIds: ['one'] });
  assert.deepEqual(f.rows[0].categories, [READY_LABEL, 'Blue', 'Legal', PROCESSING_LABEL]);
  assert.deepEqual(
    f.calls.filter((c) => c.method === 'PATCH').map((c) => c.headers['If-Match']),
    ['W/"v1"', 'W/"v2"'],
  );
  await f.queue.markProcessing({ ...access, id: 'thread', messageIds: ['one'] });
  assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 2);
  const withdrawn = env([message('two', 'thread')]);
  withdrawn.conflict = (row) => {
    row.categories = ['Blue'];
    row['@odata.etag'] = 'W/"v2"';
  };
  await withdrawn.queue.markProcessing({ ...access, id: 'thread', messageIds: ['two'] });
  assert.deepEqual(withdrawn.rows[0].categories, ['Blue']);
  const unsafe = env([message('one', 'a')]);
  delete unsafe.rows[0]['@odata.etag'];
  await assert.rejects(
    unsafe.queue.markProcessing({ ...access, id: 'a', messageIds: ['one'] }),
    /version/i,
  );
  await assert.rejects(
    unsafe.queue.markProcessing({ ...access, id: 'b', messageIds: ['one'] }),
    /conversation/i,
  );
  assert.ok(!unsafe.calls.some((c) => c.method === 'PATCH'));
});

test('a large conversation is drained in bounded slices; a later message in the same thread never gets stamped prematurely', async () => {
  const rows = Array.from({ length: 112 }, (_, i) => message('native-' + i, 'wide'));
  const f = env(rows);
  f.graphPageSize = 4;
  const first = await f.queue.getReadyThread({ ...access, id: 'wide' });
  assert.equal(first.messageIds.length, 6);
  assert.ok(first.more);
  const second = await f.queue.getReadyThread({
    ...access,
    id: 'wide',
    excludeMessageIds: first.messageIds,
  });
  assert.equal(second.messageIds.length, 6);
  assert.ok(second.messageIds.every((id) => !first.messageIds.includes(id)));
  await f.queue.markProcessing({ ...access, id: 'wide', messageIds: first.messageIds });
  assert.ok(
    rows
      .filter((r) => r.categories.includes(PROCESSING_LABEL))
      .every((r) => first.messageIds.includes(r.id)),
  );
  const seen = new Set(first.messageIds);
  for (let n = 0; n < 20; n++) {
    const snapshot = await f.queue.getReadyThread({ ...access, id: 'wide' });
    if (!snapshot.eligible) break;
    snapshot.messageIds.forEach((id) => seen.add(id));
    await f.queue.markProcessing({ ...access, id: 'wide', messageIds: snapshot.messageIds });
  }
  assert.equal(seen.size, 112);
  assert.ok(!(await f.queue.getReadyThread({ ...access, id: 'wide' })).eligible);
});

test('a single overlarge originals register retains its owner and explicit office exception; unrelated files and removed grant cannot be downloaded', async () => {
  const f = env([message('main', 'c')]);
  f.graphPageSize = 19;
  f.files.set(
    'main',
    Array.from({ length: 85 }, (_, i) => ({
      id: 'f' + i,
      name: 'exhibit ' + i,
      contentType: 'application/pdf',
      size: 15,
      '@odata.type':
        i === 0 ? '#microsoft.graph.referenceAttachment' : '#microsoft.graph.fileAttachment',
    })),
  );
  const snapshot = await f.queue.getReadyThread({ ...access, id: 'c' });
  assert.equal(snapshot.attachments.length, 81);
  assert.match(snapshot.attachments[0].unsupportedReason, /cloud link/i);
  assert.match(snapshot.attachments.at(-1).unsupportedReason, /80 attachments/);
  assert.ok(snapshot.attachments.every((a) => a.sourceMessageId === 'main'));
  const file = snapshot.attachments[1];
  let calls = 0;
  await assert.rejects(
    f.queue.getReadyAttachment({
      ...access,
      messageId: 'c',
      id: file.id,
      assertActive: async () => {
        if (++calls === 3) throw Error('Revoked');
      },
    }),
    /Revoked/,
  );
  f.rows[0].categories = [];
  await assert.rejects(
    f.queue.getReadyAttachment({ ...access, messageId: 'c', id: file.id }),
    (e) => e.status === 404,
  );
});

test('a confirmed cursor catches up across a polling gap and a continuation belongs to the exact fixed window', async () => {
  const f = env([
    message('h', 'historic', '2026-12-16T05:01:00.0000000Z'),
    message('r', 'recent', '2026-12-16T05:04:00.0000000Z'),
  ]);
  const catchup = await f.queue.listReady({
    ...access,
    after: '2026-12-16T05:03:00Z',
    before: end,
    checkpoint: start,
  });
  assert.deepEqual(catchup.ids, ['historic', 'recent']);
  f.graphPageSize = 1;
  const page = await f.queue.listReady({ ...access, after: start, before: end });
  await assert.rejects(
    f.queue.listReady({
      ...access,
      after: start,
      before: '2026-12-16T05:06:00Z',
      pageToken: page.nextPageToken,
    }),
    /continuation/,
  );
});

test('a bulk edit resumes its metadata scan and a concurrent withdrawal invalidates the changing offset', async () => {
  const rows = Array.from({ length: 16 }, (_, n) => message('n' + n, 't' + n));
  const f = env(rows);
  f.graphPageSize = 1;
  const scan = await f.queue.listReady({ ...access, after: start, before: end });
  assert.deepEqual(scan.ids, []);
  const token = JSON.parse(scan.nextPageToken),
    widened = new URL(token.link);
  widened.searchParams.set('$select', 'body');
  const count = f.calls.length;
  await assert.rejects(
    f.queue.listReady({
      ...access,
      after: start,
      before: end,
      pageToken: JSON.stringify({ ...token, link: widened.href }),
    }),
    /continuation/,
  );
  assert.equal(f.calls.length, count);
  rows[0].categories = [];
  let pageToken = scan.nextPageToken;
  await assert.rejects(
    async () => {
      do {
        const page = await f.queue.listReady({ ...access, after: start, before: end, pageToken });
        assert.deepEqual(page.ids, []);
        pageToken = page.nextPageToken;
      } while (pageToken);
    },
    (error) => error.status === 410,
  );
  pageToken = '';
  const found = new Set();
  do {
    const page = await f.queue.listReady({ ...access, after: start, before: end, pageToken });
    page.ids.forEach((id) => found.add(id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  assert.deepEqual(
    [...found].sort(),
    rows
      .slice(1)
      .map((r) => r.conversationId)
      .sort(),
  );
});

test('distinct Exchange timestamps within the same millisecond are preserved across paged discovery', async () => {
  const rows = Array.from({ length: 5 }, (_, n) =>
    message('n' + n, 't' + n, '2026-12-16T05:01:00.000000' + n + 'Z'),
  );
  const f = env(rows);
  f.graphPageSize = 2;
  const found = [];
  let pageToken = '';
  do {
    const result = await f.queue.listReady({ ...access, after: start, before: end, pageToken });
    found.push(...result.ids);
    pageToken = result.nextPageToken;
  } while (pageToken);
  assert.deepEqual(
    found,
    rows.map((r) => r.conversationId),
  );
});

test('a lost confirmation and a partially completed snapshot retry preserve every category and avoid rewriting successes', async () => {
  const rows = Array.from({ length: 9 }, (_, n) =>
    message('n' + n, 'wide', inside, [READY_LABEL, 'Office']),
  );
  const f = env(rows);
  let lost = true;
  const queue = makeOutlookQueue({
    ...f,
    write: async (...args) => {
      const saved = await f.write(...args);
      if (saved.id === 'n2' && lost) {
        lost = false;
        throw Error('Connection closed after saving');
      }
      return saved;
    },
  });
  const snapshot = { ...access, id: 'wide', messageIds: rows.map((r) => r.id) };
  await assert.rejects(queue.markProcessing(snapshot), /after saving/);
  assert.equal(rows.filter((r) => r.categories.includes(PROCESSING_LABEL)).length, 4);
  assert.equal((await queue.markProcessing(snapshot)).marked, 9);
  assert.ok(
    rows.every(
      (r) => r.categories.join('/') === [READY_LABEL, 'Office', PROCESSING_LABEL].join('/'),
    ),
  );
  assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 9);
});

test('the public provider sends an immutable message ID and exact ETag on a Graph category update', async () => {
  const f = env([message('source', 'thread')]);
  const requests = [];
  const provider = makeMailProvider({
    fetch: async (href, options) => {
      const url = new URL(href),
        headers = new Headers(options.headers),
        method = options.method || 'GET';
      requests.push({ url, headers, method });
      assert.equal(url.origin, 'https://graph.microsoft.com');
      assert.equal(headers.get('Authorization'), 'Bearer ' + access.accessToken);
      assert.match(headers.get('Prefer'), /IdType="ImmutableId"/);
      const result =
        method === 'PATCH'
          ? await f.write(access.accessToken, href, method, JSON.parse(options.body), {
              'If-Match': headers.get('If-Match'),
            })
          : await f.get(access.accessToken, href);
      return new Response(JSON.stringify(result), {
        headers: { 'Content-Type': 'application/json' },
      });
    },
    env: {},
  });
  await provider.markProcessing({
    ...access,
    provider: 'microsoft',
    id: 'thread',
    messageIds: ['source'],
  });
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 1);
  assert.equal(requests.at(-1).headers.get('If-Match'), 'W/"v1"');
  assert.deepEqual(f.rows[0].categories, [READY_LABEL, PROCESSING_LABEL]);
});

test('Exchange query fallback retains the positive Ready and conversation filters, and skips processed bodies', async () => {
  const f = env([
    message('target', 'case'),
    message('stamped', 'case', inside, [READY_LABEL, PROCESSING_LABEL]),
    message('private', 'case', inside, []),
    message('unrelated', 'elsewhere'),
  ]);
  const queue = makeOutlookQueue({
    ...f,
    get: async (token, href, ...rest) => {
      const url = new URL(href);
      if (url.searchParams.has('$orderby'))
        throw Object.assign(Error('InefficientFilter'), { status: 400 });
      return f.get(token, href, ...rest);
    },
  });
  const snapshot = await queue.getReadyThread({ ...access, id: 'case' });
  assert.deepEqual(snapshot.messageIds, ['target']);
  const listing = f.calls.find((c) => c.url.pathname.endsWith('/messages'));
  assert.match(listing.url.searchParams.get('$filter'), /conversationId eq 'case'/);
  assert.match(listing.url.searchParams.get('$filter'), /categories\/any/);
  assert.ok(!f.calls.some((c) => /\/(stamped|private|unrelated)(?:\/|$)/.test(c.url.pathname)));
});

test('revocation stops a paged discovery and tag withdrawal while reading an original releases no bytes', async () => {
  const f = env(Array.from({ length: 8 }, (_, n) => message('m' + n, 'c' + n)));
  f.graphPageSize = 1;
  let checks = 0;
  await assert.rejects(
    f.queue.listReady({
      ...access,
      after: start,
      before: end,
      assertActive: async () => {
        if (++checks === 2) throw Error('Revoked');
      },
    }),
    /Revoked/,
  );
  assert.equal(f.calls.length, 1);
  f.files.set('m0', [{ id: 'deed', name: 'unit.pdf', size: 10, contentType: 'application/pdf' }]);
  const queue = makeOutlookQueue({
    ...f,
    get: async (token, href, ...rest) => {
      const result = await f.get(token, href, ...rest);
      if (href.endsWith('/$value')) f.rows[0].categories = [];
      return result;
    },
  });
  const approved = await queue.getReadyThread({ ...access, id: 'c0' });
  await assert.rejects(
    queue.getReadyAttachment({ ...access, messageId: 'c0', id: approved.attachments[0].id }),
    (e) => e.status === 404,
  );
});
