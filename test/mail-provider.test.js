import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMailProvider } from '../src/mail-provider.js';

const env = {
  APPRAISE_GOOGLE_CLIENT_ID: 'google-client',
  APPRAISE_GOOGLE_CLIENT_SECRET: 'google-secret',
  APPRAISE_MICROSOFT_CLIENT_ID: 'microsoft-client',
  APPRAISE_MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
};
const date = '2026-12-16T10:00:00.200Z';
const queue = { readyId: 'r', processingId: 'p', historyId: '200' };
const google = {
  provider: 'google',
  accessToken: 'fixture-access',
  queue,
  id: 't1',
  connectedAt: date,
};
const asJson = (data, status = 200) => Response.json(data, { status });
const b64 = (s) => Buffer.from(s).toString('base64url');
function fixture(respond) {
  const calls = [];
  const provider = makeMailProvider({
    env,
    fetch: async (href, opts) => {
      const req = { url: new URL(href), ...opts };
      calls.push(req);
      return respond(req);
    },
  });
  return { provider, calls };
}
const auth = (provider) => ({
  provider,
  redirectUri: 'https://example.invalid/callback',
  code: 'code',
  verifier: 'proof',
  state: 'state',
});
const scopes = {
  google: 'https://www.googleapis.com/auth/gmail.modify',
  microsoft:
    'https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read offline_access',
};

function gmailDiscovery(respond) {
  return fixture(({ url }) => {
    const path = url.pathname.split('/users/me')[1];
    if (path === '/labels/r')
      return asJson({ id: 'r', name: 'ready-for-processing', type: 'user' });
    if (path === '/labels/p') return asJson({ id: 'p', name: 'processing', type: 'user' });
    return respond(path, url.searchParams);
  }).provider;
}

test('a Gmail 204 on the first message list still discovers an older thread tagged after connection', async () => {
  const provider = gmailDiscovery((path, params) => {
    if (path === '/messages') {
      assert.equal(params.get('labelIds'), 'r');
      return new Response(null, { status: 204 });
    }
    assert.equal(path, '/history');
    assert.equal(params.get('startHistoryId'), queue.historyId);
    return asJson({
      historyId: '203',
      history: [{ labelsAdded: [{ message: { threadId: 'tagged-later' }, labelIds: ['r'] }] }],
    });
  });
  const first = await provider.listReady(google);
  assert.deepEqual(first.ids, []);
  assert.ok(first.nextPageToken);
  const next = await provider.listReady({ ...google, pageToken: first.nextPageToken });
  assert.deepEqual(next, { ids: ['tagged-later'], nextPageToken: '', checkpoint: '203' });
});

test('Gmail discovery keeps a missing history checkpoint or an unreadable list retryable', async () => {
  for (const [status, body, checkpoint] of [
    [204, null, '201'],
    [200, '', ''],
    [200, '<html>', ''],
  ]) {
    const provider = gmailDiscovery((path) => {
      assert.equal(path, checkpoint ? '/history' : '/messages');
      return new Response(body, { status });
    });
    await assert.rejects(provider.listReady({ ...google, checkpoint }), (e) => e.status === status);
  }
});

test('both delegated consent URLs use PKCE, offline access and the exact mailbox tagging scopes', async () => {
  for (const name of ['google', 'microsoft']) {
    const { provider, calls } = fixture(() =>
      asJson({
        access_token: 't',
        refresh_token: 'r',
        scope: scopes[name],
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    );
    const url = new URL(provider.authorizationUrl(auth(name)));
    assert.equal(
      url.origin,
      name === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com',
    );
    assert.equal(url.searchParams.get('scope'), scopes[name]);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('code_challenge'));
    if (name === 'google') assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.ok(!url.href.includes('secret'));
    const result = await provider.exchange(auth(name));
    assert.equal(result.refreshToken, 'r');
    assert.equal(new URLSearchParams(calls[0].body).get('code_verifier'), 'proof');
    assert.equal(calls[0].redirect, 'error');
    await provider.refresh({ provider: name, refreshToken: 'r' });
    assert.equal(new URLSearchParams(calls[1].body).get('grant_type'), 'refresh_token');
  }
});
test('read-only and missing initial grants cannot activate queues; a refresh with unchanged omitted scopes remains usable', async () => {
  for (const [name, scope] of [
    ['microsoft', 'Mail.Read User.Read'],
    ['google', 'https://www.googleapis.com/auth/gmail.readonly'],
    ['google', undefined],
  ]) {
    const { provider } = fixture(() => asJson({ access_token: 't', expires_in: 3600, scope }));
    await assert.rejects(provider.exchange(auth(name)), (e) => e.code === 'invalid_grant');
    if (scope)
      await assert.rejects(
        provider.refresh({ provider: name, refreshToken: 'r' }),
        (e) => e.code === 'invalid_grant',
      );
    else
      assert.equal(
        (await provider.refresh({ provider: name, refreshToken: 'r' })).accessToken,
        't',
      );
  }
});

const oldRequest =
  'Please value the apartment for mortgage. Applicant: Old Applicant. Address: Old Road. Property ID: P-11. Requester: Old Bank.';
function msg(parts = []) {
  return {
    id: 'm1',
    threadId: 't1',
    internalDate: String(Date.parse(date)),
    labelIds: ['r'],
    snippet: oldRequest,
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'Subject', value: 'Office request' },
        { name: 'From', value: 'source@example.invalid' },
      ],
      parts,
    },
  };
}
const html = (s) => ({ mimeType: 'text/html', body: { data: b64(s) } });
const text = (s) => ({ mimeType: 'text/plain', body: { data: b64(s) } });
function tagged(raw, options = {}) {
  const proof = () => ({
    id: raw.id,
    threadId: raw.threadId,
    labelIds: raw.labelIds,
    internalDate: raw.internalDate,
  });
  return fixture((req) => {
    const { url } = req;
    assert.equal(req.headers.Authorization, 'Bearer fixture-access');
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    if (url.pathname.endsWith('/labels/r'))
      return asJson({ id: 'r', name: 'ready-for-processing', type: 'user' });
    if (url.pathname.endsWith('/labels/p'))
      return asJson({ id: 'p', name: 'processing', type: 'user' });
    if (url.pathname.endsWith('/threads/t1')) return asJson({ id: 't1', messages: [proof()] });
    if (url.pathname.endsWith('/messages/m1')) {
      if (url.searchParams.get('format') === 'full') return options.full?.(req) || asJson(raw);
      return asJson(
        url.searchParams.get('fields')?.includes('payload')
          ? { ...proof(), payload: { headers: raw.payload.headers } }
          : proof(),
      );
    }
    if (url.pathname.includes('/attachments/')) return options.download(req);
    if (url.pathname.endsWith('/messages/batchModify')) {
      assert.equal(req.method, 'POST');
      assert.deepEqual(JSON.parse(req.body), { ids: ['m1'], addLabelIds: ['p'] });
      raw.labelIds.push('p');
      return new Response(null, { status: 204 });
    }
    assert.fail('Unexpected provider request ' + url.pathname);
  });
}

test('the public Ready adapter preserves MIME originals and accepts an empty response from Gmail batchModify', async () => {
  const content = 'Original receipt';
  const raw = msg([
    text('Address: Sample Road'),
    {
      mimeType: 'application/pdf',
      filename: 'bank.pdf',
      body: { size: content.length, attachmentId: 'server-file' },
    },
    {
      partId: '2',
      mimeType: 'image/png',
      filename: 'photo.png',
      body: { size: content.length, data: b64(content) },
    },
  ]);
  const { provider } = tagged(raw, {
    download: () => asJson({ data: b64(content), size: content.length }),
  });
  const thread = await provider.getReadyThread(google);
  assert.equal(thread.receivedAt, date);
  assert.equal(thread.subject, 'Office request');
  assert.deepEqual(thread.messageIds, ['m1']);
  assert.deepEqual(
    thread.attachments.map((x) => x.name),
    ['bank.pdf', 'photo.png'],
  );
  for (const f of thread.attachments) {
    assert.equal(f.sourceMessageId, 'm1');
    assert.deepEqual(
      await provider.getReadyAttachment({ ...google, messageId: 't1', id: f.id }),
      Buffer.from(content),
    );
  }
  assert.deepEqual(await provider.markProcessing({ ...google, messageIds: thread.messageIds }), {
    marked: 1,
  });
  assert.deepEqual(await provider.getReadyThread(google), { id: 't1', eligible: false });
  assert.deepEqual(raw.labelIds, ['r', 'p']);
});

test('tagged Gmail preserves the current author, quoted-thread boundaries and enclosing RFC822 attachment metadata', async () => {
  const attached = {
    partId: '2',
    mimeType: 'message/rfc822',
    body: { attachmentId: 'forward', size: 20 },
    parts: [
      text(oldRequest),
      { filename: 'nested.pdf', mimeType: 'application/pdf', body: { attachmentId: 'nested-pdf' } },
    ],
  };
  for (const body of [
    '<blockquote type="cite">' + oldRequest + '</blockquote>',
    '<div class="gmail_quote gmail_quote_container"><div class="gmail_attr">On Friday:</div>' +
      oldRequest +
      '</div>',
    '<div class="moz-cite-prefix" title="a > b">On Friday:</div><blockquote>' +
      oldRequest +
      '</blockquote>',
    '<div id="x_divRplyFwdMsg">From: A</div><p>' + oldRequest + '</p>',
  ]) {
    const raw = msg([text('Thanks ' + oldRequest), html('<div>Thanks</div>' + body), attached]);
    const { provider } = tagged(raw);
    const t = await provider.getReadyThread(google);
    assert.equal(t.body, 'Thanks');
    assert.equal(t.bodyTruncated, false);
    assert.equal(t.attachments.length, 1);
    assert.equal(t.attachments[0].mime, 'message/rfc822');
  }
  for (const body of [
    '<p>New instruction.</p><blockquote>' + oldRequest + '</blockquote>',
    '<blockquote>' + oldRequest + '</blockquote><p>New instruction.</p>',
  ]) {
    const { provider } = tagged(msg([html(body)]));
    assert.equal((await provider.getReadyThread(google)).body, 'New instruction.');
  }
});

test('bounded MIME fallback retains tagged metadata without treating a snippet or embedded attachment as current-author text', async () => {
  const raw = msg([html(oldRequest)]);
  raw.internalDate = null;
  const { provider } = tagged(raw, {
    full: () => new Response('{}', { headers: { 'Content-Length': '27000000' } }),
  });
  const t = await provider.getReadyThread(google);
  assert.equal(t.eligible, true);
  assert.equal(t.body, '');
  assert.equal(t.receivedAt, '');
  assert.equal(t.bodyTruncated, true);
  assert.match(t.attachments[0].unsupportedReason, /bounded/);
  const embedded = tagged(
    msg([{ partId: '0', mimeType: 'message/rfc822', parts: [text(oldRequest)] }]),
  );
  const e = await embedded.provider.getReadyThread(google);
  assert.equal(e.body, '');
  assert.match(e.attachments[0].unsupportedReason, /unavailable/);
});

test('large and malformed originals stay traceable through the tag-aware adapter', async () => {
  const raw = msg([
    text('Please appraise my flat.'),
    {
      mimeType: 'application/pdf',
      filename: 'plans.pdf',
      body: { attachmentId: 'plans', size: 20_000_000 },
    },
    {
      mimeType: 'application/pdf',
      filename: 'small.pdf',
      body: { attachmentId: 'original', size: 3 },
    },
  ]);
  for (const [reply, status] of [
    [() => asJson({}), 404],
    [() => asJson({ data: '%%' }), 422],
    [() => asJson({ data: b64('ok'), size: 5 }), 422],
    [() => new Response('', { headers: { 'Content-Length': '27000000' } }), 413],
  ]) {
    const { provider } = tagged(raw, { download: reply });
    const t = await provider.getReadyThread(google);
    assert.equal(t.bodyTruncated, false);
    assert.match(t.attachments[0].unsupportedReason, /limit/i);
    await assert.rejects(
      provider.getReadyAttachment({ ...google, messageId: 't1', id: t.attachments[1].id }),
      (e) => e.status === status,
    );
  }
});

test('redacted transient provider failures are retryable and the public provider exposes only the tag queue', async () => {
  const { provider } = fixture(() => asJson({ error: { message: 'private mailbox text' } }, 429));
  await assert.rejects(
    provider.getReadyThread(google),
    (e) => e.status === 429 && !e.message.includes('private mailbox text'),
  );
  for (const method of ['listMessages', 'getMessage', 'getAttachment'])
    assert.equal(provider[method], undefined);
});
