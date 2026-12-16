import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMailProvider } from '../src/mail-provider.js';
import { makeMailIntake } from '../src/mail-intake.js';

const env = {
  APPRAISE_GOOGLE_CLIENT_ID: 'google-client',
  APPRAISE_GOOGLE_CLIENT_SECRET: 'google-secret',
  APPRAISE_MICROSOFT_CLIENT_ID: 'microsoft-client',
  APPRAISE_MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
};
const after = '2026-12-16T10:00:00.200Z';
const before = '2026-12-16T10:30:00.300Z';
const accessToken = 'test-only-access-token';
const google = { provider: 'google', folder: 'INBOX', accessToken };
const microsoft = { provider: 'microsoft', folder: 'Inbox', accessToken };
const asJson = (data, status = 200) => Response.json(data, { status });
function fixture(respond) {
  const requests = [];
  const provider = makeMailProvider({
    env,
    fetch: async (url, options) => {
      const request = { url: new URL(url), ...options };
      requests.push(request);
      return respond(request);
    },
  });
  return { provider, requests };
}

test('Google consent requests read-only offline mail with PKCE and exchanges the bound code', async () => {
  const { provider, requests } = fixture(() =>
    asJson({
      access_token: 'access',
      refresh_token: 'refresh',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  );
  const redirectUri = 'https://app.example/callback';
  const url = new URL(
    provider.authorizationUrl({
      provider: 'google',
      redirectUri,
      state: 'state',
      verifier: 'proof',
    }),
  );
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.ok(!url.toString().includes('google-secret'));
  await provider.exchange({ provider: 'google', redirectUri, code: 'opaque', verifier: 'proof' });
  const [request] = requests;
  assert.equal(request.url.href, 'https://oauth2.googleapis.com/token');
  assert.equal(new URLSearchParams(request.body).get('code_verifier'), 'proof');
  assert.equal(request.redirect, 'error');
});

test('Gmail lists the chosen label with time bounds, preserves MIME part IDs and exact attachment bytes', async () => {
  const content = 'Original receipt';
  const encoded = Buffer.from(content).toString('base64url');
  const payload = {
    mimeType: 'multipart/mixed',
    headers: [
      { name: 'Subject', value: 'Valuation' },
      { name: 'From', value: 'Firm <firm@example.com>' },
    ],
    parts: [
      {
        partId: '0',
        mimeType: 'text/plain',
        body: { data: Buffer.from('Address: Sample Road').toString('base64url') },
      },
      {
        partId: '1',
        mimeType: 'application/pdf',
        filename: 'bank.pdf',
        body: { size: content.length, attachmentId: 'large-part' },
      },
      {
        partId: '2',
        mimeType: 'image/png',
        filename: 'small.png',
        body: { size: content.length, data: encoded },
      },
    ],
  };
  const { provider, requests } = fixture(({ url }) => {
    if (url.pathname.endsWith('/messages'))
      return asJson({ messages: [{ id: 'm1' }], nextPageToken: 'next' });
    if (url.pathname.endsWith('/attachments/large-part'))
      return asJson({ data: encoded, size: content.length });
    return asJson({ id: 'm1', internalDate: String(Date.parse(after)), payload });
  });
  const page = await provider.listMessages({
    ...google,
    folder: 'Label_42',
    after,
    before,
    pageToken: 'opaque',
  });
  assert.deepEqual(page, { ids: ['m1'], nextPageToken: 'next' });
  assert.equal(requests[0].url.searchParams.get('labelIds'), 'Label_42');
  assert.match(requests[0].url.searchParams.get('q'), /^after:\d+ before:\d+$/);
  assert.equal(requests[0].url.searchParams.get('pageToken'), 'opaque');
  const message = await provider.getMessage({ ...google, id: 'm1' });
  assert.match(message.from, /firm@example.com/);
  assert.match(message.body, /Sample Road/);
  assert.equal(message.receivedAt, after);
  for (const item of message.attachments) {
    const original = await provider.getAttachment({
      ...google,
      messageId: message.id,
      id: item.id,
    });
    assert.equal(original.toString(), content);
  }
  assert.deepEqual(
    message.attachments.map((a) => a.name),
    ['bank.pdf', 'small.png'],
  );
  assert.ok(requests.every((r) => r.headers.Authorization === 'Bearer ' + accessToken));
});

test('Microsoft uses immutable IDs, follows the provider page and retains unsupported attachment provenance', async () => {
  const base = 'https://graph.microsoft.com/v1.0/me/mailFolders/Inbox/messages';
  const next = base + '?$skiptoken=opaque';
  const { provider, requests } = fixture(({ url }) => {
    if (url.pathname.endsWith('mailFolders/Inbox/messages'))
      return asJson({
        value: [{ id: 'stable-id' }],
        '@odata.nextLink': url.href === next ? undefined : next,
      });
    if (url.pathname.endsWith('/attachments'))
      return asJson({
        value: [
          {
            '@odata.type': '#microsoft.graph.fileAttachment',
            id: 'file',
            name: 'instructions.pdf',
            contentType: 'application/pdf',
            size: 3,
          },
          {
            '@odata.type': '#microsoft.graph.referenceAttachment',
            id: 'link',
            name: 'linked exhibit',
            size: 0,
          },
          {
            '@odata.type': '#microsoft.graph.fileAttachment',
            id: 'huge',
            name: 'large exhibit',
            size: 30_000_000,
          },
        ],
      });
    if (url.pathname.endsWith('/$value')) return new Response(Buffer.from([1, 2, 3]));
    return asJson({
      id: 'stable-id',
      subject: 'Bank request',
      receivedDateTime: after,
      from: { emailAddress: { address: 'bank@example.com' } },
      body: { contentType: 'text', content: 'A request' },
    });
  });
  const first = await provider.listMessages({ ...microsoft, after, before });
  assert.equal(first.nextPageToken, next);
  const second = await provider.listMessages({
    ...microsoft,
    after,
    before,
    pageToken: first.nextPageToken,
  });
  assert.equal(second.nextPageToken, '');
  const message = await provider.getMessage({ ...microsoft, id: 'stable-id' });
  assert.equal(message.received, after);
  assert.equal(message.attachments[0].id, 'file');
  assert.match(message.attachments[1].unsupportedReason, /link|reference/i);
  assert.match(message.attachments[2].unsupportedReason, /limit|size|large/i);
  assert.deepEqual(
    await provider.getAttachment({ ...microsoft, messageId: message.id, id: 'file' }),
    Buffer.from([1, 2, 3]),
  );
  assert.ok(requests.every((r) => r.headers.Prefer.includes('ImmutableId')));
});

test('a Graph continuation must stay on the approved mail endpoint and HTTP errors redact provider responses', async () => {
  const secret = 'untrusted-secret-in-the-response';
  const { provider, requests } = fixture(() => asJson({ error: { message: secret } }, 429));
  for (const pageToken of [
    'https://bad.example/next',
    'https://other@graph.microsoft.com/v1.0/me/messages',
    'https://graph.microsoft.com/v1.0/me/drive/items',
  ]) {
    await assert.rejects(
      provider.listMessages({ ...microsoft, after, before, pageToken }),
      /continuation|page/i,
    );
  }
  assert.equal(requests.length, 0);
  await assert.rejects(
    provider.getMessage({ ...google, id: 'm1' }),
    (error) => error.status === 429 && !error.message.includes(secret),
  );
});

test('Microsoft consent requests only profile and read-only mail with renewable delegated access', () => {
  const { provider } = fixture(() => assert.fail());
  const url = new URL(
    provider.authorizationUrl({
      provider: 'microsoft',
      redirectUri: 'https://app.example/callback',
      state: 'bound',
      verifier: 'proof',
    }),
  );
  assert.equal(url.origin, 'https://login.microsoftonline.com');
  assert.match(url.pathname, /^\/common\/oauth2\/v2.0\/authorize$/);
  const permissions = url.searchParams
    .get('scope')
    .split(' ')
    .map((scope) => scope.split('/').pop());
  assert.deepEqual(permissions.sort(), ['Mail.Read', 'User.Read', 'offline_access'].sort());
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('a message too large for a single fetch supplies metadata and an explicit triage marker without fabricating its date', async () => {
  const { provider } = fixture(({ url }) => {
    if (url.searchParams.get('format') === 'full')
      return new Response('{}', { headers: { 'Content-Length': '27000000' } });
    return asJson({
      id: 'm1',
      internalDate: null,
      snippet: 'Original available from the mailbox',
      payload: { headers: [{ name: 'Subject', value: 'Request' }] },
    });
  });
  const mail = await provider.getMessage({ ...google, id: 'm1' });
  assert.equal(mail.subject, 'Request');
  assert.equal(mail.receivedAt, '');
  assert.equal(mail.bodyTruncated, true);
  assert.match(mail.attachments[0].unsupportedReason, /originals/i);
});

test('consent checks the actual Microsoft folder and rejects a grant that omitted read access', async () => {
  const { provider, requests } = fixture(({ url }) => {
    if (url.hostname === 'login.microsoftonline.com')
      return asJson({ access_token: 'opaque', scope: 'User.Read', expires_in: 3599 });
    return url.pathname.endsWith('/me')
      ? asJson({ id: 'directory-object-id', userPrincipalName: 'officer@example.com' })
      : asJson({ id: 'inbox' });
  });
  const profile = await provider.mailbox({ ...microsoft });
  assert.deepEqual(profile, { id: 'directory-object-id', address: 'officer@example.com' });
  assert.equal(requests[1].url.pathname, '/v1.0/me/mailFolders/Inbox');
  await assert.rejects(
    provider.refresh({ provider: 'microsoft', refreshToken: 'secret' }),
    (error) => error.code === 'invalid_grant',
  );
});

test('unavailable, malformed and oversized original attachments carry a triage status', async () => {
  for (const [response, status] of [
    [() => asJson({}), 404],
    [() => asJson({ data: '??', size: 2 }), 422],
    [() => asJson({ data: 'cGRm', size: 42 }), 422],
    [() => new Response('{}', { headers: { 'content-length': '20000000' } }), 413],
  ]) {
    const { provider } = fixture(response);
    await assert.rejects(
      provider.getAttachment({ ...google, messageId: 'm1', id: 'original' }),
      (err) => err.status === status,
    );
  }
});

test('a multi-page attachment collection preserves the first 80 originals and flags any excess', async () => {
  let page = 0;
  const next = 'https://graph.microsoft.com/v1.0/me/messages/m1/attachments?$skip=42';
  const { provider } = fixture(({ url }) => {
    if (!url.pathname.endsWith('/attachments'))
      return asJson({
        id: 'm1',
        subject: 'Multiple enclosures',
        receivedDateTime: before,
        body: { content: 'text' },
      });
    const start = page++ === 0 ? 0 : 42;
    return asJson({
      value: Array.from({ length: 42 }, (_, i) => ({
        id: 'file-' + (i + start),
        name: 'file-' + (i + start),
        size: 1,
      })),
      '@odata.nextLink': start ? undefined : next,
    });
  });
  const mail = await provider.getMessage({ ...microsoft, id: 'm1' });
  assert.equal(mail.attachments.length, 81);
  assert.ok(mail.attachments.slice(0, -1).every((f) => !f.unsupportedReason));
  assert.match(mail.attachments.at(-1).unsupportedReason, /80 attachments/);
});

test('Gmail plus-recipient scope verifies the connected primary mailbox and cannot introduce query operators', async () => {
  const { provider, requests } = fixture(({ url }) =>
    url.pathname.endsWith('/profile')
      ? asJson({ emailAddress: 'Bank@example.com' })
      : asJson({ messages: [] }),
  );
  const scoped = { ...google, folder: 'To:Bank+TEST@Example.com' };
  await provider.mailbox(scoped);
  await assert.rejects(
    provider.mailbox({ ...google, folder: 'to:else+test@example.com' }),
    /primary address/i,
  );
  await provider.listMessages({ ...scoped, after, before });
  const filter = requests.at(-1).url.searchParams;
  assert.match(filter.get('q'), /^deliveredto:bank\+test@example\.com after:\d+ before:\d+$/);
  assert.equal(filter.has('labelIds'), false);
  for (const folder of [
    'to:bank@example.com',
    'to:bank+test@example.com OR in:inbox',
    'to:bank+test@example.com&labelIds=INBOX',
  ]) {
    await assert.rejects(
      provider.listMessages({ ...google, folder, after, before }),
      /tagged Google recipient/,
    );
  }
});
test('mismatched primary Delivered-To, missing proof or oversized proof prevents fetching any Gmail message body', async () => {
  const recipient = 'bank+test@example.com',
    scoped = { ...google, folder: 'to:' + recipient };
  for (const reply of [
    () =>
      asJson({
        id: 'm1',
        payload: {
          headers: [
            { name: 'Delivered-To', value: 'bank@example.com' },
            { name: 'Delivered-To', value: recipient },
          ],
        },
      }),
    () => asJson({ id: 'm1', payload: { headers: [{ name: 'To', value: recipient }] } }),
    () => asJson({}, 404),
    () => new Response('{}', { headers: { 'Content-Length': '800000' } }),
  ]) {
    const { provider, requests } = fixture(reply);
    assert.deepEqual(await provider.getMessage({ ...scoped, id: 'm1' }), {
      id: 'm1',
      eligible: false,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.searchParams.get('metadataHeaders'), 'Delivered-To');
    assert.equal(requests[0].url.searchParams.get('format'), 'metadata');
  }
  const { provider } = fixture(() =>
    asJson({
      id: 'm1',
      internalDate: '1001000',
      payload: { headers: [{ name: 'Delivered-To', value: recipient.toUpperCase() }] },
    }),
  );
  assert.equal((await provider.getMessage({ ...scoped, id: 'm1' })).eligible, true);
});

const oldRequest =
  'Please value the apartment for mortgage. Applicant: Old Applicant. Address: Old Road. Property ID: P-11. Requester: Old Bank.';
const b64 = (x) => Buffer.from(x).toString('base64url');
function googleHtml(body, extra = []) {
  return {
    id: 'm1',
    internalDate: String(Date.parse(after)),
    snippet: oldRequest,
    payload: {
      mimeType: 'multipart/mixed',
      headers: [{ name: 'Subject', value: 'Re: Property valuation request' }],
      parts: [{ mimeType: 'text/html', body: { data: b64(body) } }, ...extra],
    },
  };
}
test('Gmail keeps the reply author text, strips HTML history and registers attached messages as single originals', async () => {
  const embedded = {
    partId: '4',
    mimeType: 'message/rfc822',
    body: { attachmentId: 'forward.eml', size: 100 },
    parts: [
      { mimeType: 'text/plain', body: { data: b64(oldRequest) } },
      {
        partId: '4.2',
        mimeType: 'application/pdf',
        filename: 'old-mortgage.pdf',
        body: { attachmentId: 'old-pdf' },
      },
    ],
  };
  for (const history of [
    '<blockquote type="cite"><div>' + oldRequest + '</div></blockquote>',
    '<div class="gmail_quote gmail_quote_container"><div class="gmail_attr">On Friday:</div>' +
      oldRequest +
      '</div>',
    '<div class="moz-cite-prefix" title="literal > character">On Friday:</div><blockquote>' +
      oldRequest +
      '</blockquote>',
  ]) {
    const { provider } = fixture(() =>
      asJson(googleHtml('<div>Thanks</div>' + history, [embedded])),
    );
    const m = await provider.getMessage({ ...google, id: 'm1' });
    assert.equal(m.body.trim(), 'Thanks');
    assert.deepEqual(
      m.attachments.map((x) => x.id),
      ['forward.eml'],
    );
    assert.equal(m.attachments[0].mime, 'message/rfc822');
    assert.equal(m.bodyTruncated, false);
  }
});

test('explicit current instructions above or below a quoted block survive while a MIME attachment alone never supplies current text', async () => {
  const current = 'Please appraise the new flat at Fresh Lane.';
  const quoted = '<blockquote><p>' + oldRequest + '</p></blockquote>';
  for (const html of [current + quoted, quoted + '<p>' + current + '</p>']) {
    const { provider } = fixture(() => asJson(googleHtml(html)));
    assert.equal((await provider.getMessage({ ...google, id: 'm1' })).body.trim(), current);
  }
  const { provider } = fixture(() =>
    asJson({
      id: 'm1',
      internalDate: String(Date.parse(after)),
      snippet: oldRequest,
      payload: {
        mimeType: 'multipart/mixed',
        parts: [
          {
            partId: '0',
            mimeType: 'message/rfc822',
            parts: [{ mimeType: 'text/plain', body: { data: b64(oldRequest) } }],
          },
        ],
      },
    }),
  );
  const attached = await provider.getMessage({ ...google, id: 'm1' });
  assert.equal(attached.body, '');
  assert.match(attached.attachments[0].unsupportedReason, /unavailable/i);
});

test('Microsoft requests unique HTML, keeps an intentionally empty unique body and discards Outlook reply headers and later sibling history', async () => {
  for (const [provided, wanted] of [
    [
      {
        uniqueBody: { contentType: 'html', content: '<div>Thanks</div>' },
        body: { contentType: 'text', content: oldRequest },
      },
      'Thanks',
    ],
    [
      {
        uniqueBody: { contentType: 'html', content: '' },
        body: { contentType: 'text', content: oldRequest },
      },
      '',
    ],
    [
      {
        uniqueBody: {
          contentType: 'html',
          content:
            '<p>Thanks</p><div id="divRplyFwdMsg">From: A</div><section>' +
            oldRequest +
            '</section>',
        },
      },
      'Thanks',
    ],
    [
      {
        uniqueBody: {
          contentType: 'html',
          content: '<p>Thanks</p><div id="x_divRplyFwdMsg"><p>From: A</p></div>' + oldRequest,
        },
      },
      'Thanks',
    ],
    [
      {
        uniqueBody: {
          contentType: 'html',
          content: '<p>Thanks</p><blockquote>' + oldRequest + '</blockquote>',
        },
      },
      'Thanks',
    ],
    [
      {
        uniqueBody: {
          contentType: 'html',
          content:
            '<div>Please appraise Fresh Lane.</div><div class="OutlookMessageHeader">From: X</div>' +
            oldRequest,
        },
      },
      'Please appraise Fresh Lane.',
    ],
  ]) {
    const { provider, requests } = fixture(({ url }) =>
      url.pathname.endsWith('/attachments')
        ? asJson({ value: [] })
        : asJson({
            id: 'm1',
            subject: 'Re: Property valuation request',
            receivedDateTime: after,
            ...provided,
          }),
    );
    const m = await provider.getMessage({ ...microsoft, id: 'm1' });
    assert.equal(m.body.trim(), wanted);
    assert.ok(requests[0].url.searchParams.get('$select').split(',').includes('uniqueBody'));
    assert.match(requests[0].headers.Prefer, /body-content-type="html"/);
  }
});

test('Gmail uses structured HTML quote boundaries when its plain-text alternative was flattened', async () => {
  const mail = googleHtml('<p>Thanks</p><blockquote>' + oldRequest + '</blockquote>');
  mail.payload.mimeType = 'multipart/alternative';
  mail.payload.parts.unshift({
    mimeType: 'text/plain',
    body: { data: b64('Thanks ' + oldRequest) },
  });
  const { provider } = fixture(() => asJson(mail));
  assert.equal((await provider.getMessage({ ...google, id: 'm1' })).body, 'Thanks');
});

test('both provider preview fallbacks hold a positive-looking thread before Rovo, attachments or Jira', async () => {
  const tooLarge = () => new Response('{}', { headers: { 'Content-Length': '27000000' } });
  for (const route of [google, microsoft]) {
    const { provider } = fixture(({ url }) => {
      if (
        url.searchParams.get('format') === 'full' ||
        url.searchParams.get('$select')?.includes('uniqueBody')
      )
        return tooLarge();
      if (url.pathname.endsWith('/attachments')) return asJson({ value: [] });
      return route.provider === 'google'
        ? asJson({
            id: 'm1',
            internalDate: String(Date.parse(after)),
            snippet: oldRequest,
            payload: { headers: [{ name: 'Subject', value: oldRequest }] },
          })
        : asJson({
            id: 'm1',
            subject: oldRequest,
            receivedDateTime: after,
            bodyPreview: oldRequest,
          });
    });
    const rows = new Map(),
      effects = [];
    const worker = makeMailIntake({
      store: {
        read: async (k) => structuredClone(rows.get(k)),
        async write(k, expected, data) {
          assert.equal(rows.get(k)?.revision || 0, expected);
          rows.set(k, { revision: expected + 1, data: structuredClone(data) });
        },
      },
      now: () => new Date(before),
      screen: async () => {
        effects.push('Rovo');
        return { status: 'valuation' };
      },
      jira: {
        createIssue: async () => {
          effects.push('Jira');
        },
      },
    });
    let message;
    await worker.poll({
      ...route,
      projectId: '20',
      ownerId: 'office',
      config: { offices: ['office'] },
      connectionId: 'test',
      mailboxId: 'fixture',
      connectedAt: Date.parse(after) - 1000,
      isActive: async () => true,
      source: {
        listMessages: async () => ({ ids: ['m1'], nextPageToken: '' }),
        async getMessage({ id }) {
          message = await provider.getMessage({ ...route, id });
          return message;
        },
        getAttachment: async () => {
          effects.push('download');
        },
      },
    });
    assert.equal(message.bodyTruncated, true);
    assert.equal(message.body, '');
    assert.deepEqual(effects, []);
    const receipt = [...rows.entries()].find(([k]) => k.startsWith('mail-receipt:'))?.[1].data;
    assert.equal(receipt.state, 'uncertain');
    assert.doesNotMatch(JSON.stringify([...rows.values()]), /Old Applicant|Old Road/);
  }
});

test('a verified current message remains complete when only an attached original exceeds the byte cap', async () => {
  const { provider } = fixture(() =>
    asJson(
      googleHtml('<div>Please appraise my flat at Fresh Lane.</div>', [
        {
          partId: '2',
          filename: 'plans.pdf',
          mimeType: 'application/pdf',
          body: { attachmentId: 'plans', size: 20_000_000 },
        },
      ]),
    ),
  );
  const m = await provider.getMessage({ ...google, id: 'm1' });
  assert.equal(m.bodyTruncated, false);
  assert.equal(m.body, 'Please appraise my flat at Fresh Lane.');
  assert.match(m.attachments[0].unsupportedReason, /limit/i);
});
